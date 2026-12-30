import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Resizer, usePersistentSize } from "./layout/Split";
import { ChatPane, type ChatAnchor } from "./panes/ChatPane";
import { Dashboard } from "./panes/Dashboard";
import { ExplorerStack } from "./panes/ExplorerStack";
import { BranchStatus } from "./panes/BranchStatus";
import { EditorFacts } from "./panes/EditorFacts";
import { GitPane } from "./panes/GitPane";
import { Palette } from "./panes/Palette";
import { SearchPane } from "./panes/SearchPane";
import { Settings, type SettingsSection } from "./panes/Settings";
import { Sheet } from "./panes/Sheet";
import { TabGlyph } from "./panes/TabGlyph";
import { UnsavedFiles } from "./panes/UnsavedFiles";
import { StatusPanel, type ChatStats } from "./panes/StatusPanel";
import { SessionsPane } from "./panes/SessionsPane";
import {
  TerminalPanel,
  type TerminalActions,
  type TerminalDock,
} from "./panes/TerminalPanel";
import { TerminalPane } from "./panes/TerminalPane";
import { HistoryPane } from "./panes/HistoryPane";
import { QuickPromptsPane } from "./panes/QuickPromptsPane";
import ChangesPane from "./panes/ChangesPane";
import { DiffView } from "./panes/Viewer";
import { DebugLog } from "./panes/DebugLog";
import { AboutDialog, ISSUES_URL, REPO_URL, ShortcutsDialog } from "./panes/HelpPanels";
import { UpdateStatus, type UpdateActions } from "./panes/UpdatePanel";
import { MenuBar } from "./panes/MenuBar";
import {
  appEntries,
  buildBarMenus,
  ID,
  tabMenu,
  themeCommandId,
  viewEntries,
  type TabMenuContext,
} from "./panes/menus";
import { PaneBoundary } from "./panes/PaneBoundary";
import {
  claudeKill,
  claudeStatus,
  controlRespond,
  discoverRepos,
  focusWindow,
  homeDir,
  onControlRequest,
  isControlWindow,
  claimControl,
  onSessionTransition,
  openExternal,
  openWindow,
  postNotification,
  ptyList,
  renameSession,
  revealPath,
  sessionOwner,
} from "./lib/ipc";
import {
  DEFAULT_ALERT_PREFS,
  alertText,
  shouldAlert,
  type AlertPrefs,
} from "./lib/alerts";
import { closeDecision, PROMPT_DRAFT, saveAll, unsavedName } from "./lib/closeGuard";
import { clearDebug } from "./lib/debugLog";
import { copyText } from "./lib/editing";
import { consumeReveal } from "./lib/editorReveal";
import { isUnder, repointPath } from "./lib/fileOps";
import { baseName, resolvePath } from "./lib/paths";
import {
  ClearIcon,
  FilesIcon,
  FindReplaceIcon,
  HistoryIcon,
  MongooseLogo,
  PencilIcon,
  QuickPromptsIcon,
  DashboardIcon,
  SettingsIcon,
  RemoteControlIcon,
  TerminalIcon,
  SourceControlIcon,
} from "./lib/icons";
import { cronMatches, parseCron } from "./lib/cron";
import {
  promptOf,
  sentAttempts,
  staleAttempts,
  wasTried,
  withoutAttempts,
  withoutTried,
  withTried,
  type Handoff,
  type InFlight,
  type Tried,
} from "./lib/oneOffRuns";
import {
  attachSession,
  readRuns,
  recordRun,
  skipped,
  started,
  writeRuns,
  type RunEntry,
} from "./lib/runLedger";
import {
  dueOneOffs,
  heldPrompt,
  isTimed,
  newPromptId,
  PROMPTS_CHANGED_EVENT,
  PROMPTS_KEY,
  readPrompts,
  removePrompt,
  toLocalInput,
  writePrompts,
  attemptKey,
  claimMinute,
  readFired,
  writeFired,
  DIRECT_KEEP,
  type DirectRequest,
  type PasteRequest,
  type QuickPrompt,
} from "./lib/quickPrompts";
import {
  callerOf,
  describeScheduled,
  findSession,
  planCancel,
  planFork,
  planNewSession,
  planSchedule,
  controlSpawnMode,
  promptSpawnMode,
  type ControlRequest,
} from "./lib/sessionControl";
import { repoLabel } from "./lib/visitedRepos";
import { blameShown, setBlameShown, subscribeBlame } from "./lib/blame";
import { claimedByShell, runChord, type Command } from "./lib/commands";
import type { MatchTarget } from "./lib/matchTarget";
import { CHORD, formatChord } from "./lib/keybindings";
import { MenuProvider, useMenu } from "./lib/menu";
import {
  aliasRepoRoot,
  knownRepoRoot,
  rememberRepoRoot,
  repoRoot,
  warmRepoRoots,
} from "./lib/repoRoot";
import {
  KEYS,
  readBoolean,
  readBoolMap,
  readEnum,
  readJson,
  readString,
  writeBoolean,
  writeJson,
  writeString,
} from "./lib/persist";
import { installPrimarySelectionBridge } from "./lib/primary";
import { installUndoKeys } from "./lib/undoKeys";
import { hasBeenSeen, noteShown, readShown } from "./lib/lastShown";
import { retirableTabs, sessionsById } from "./lib/tabRetire";
import { SessionFlagsProvider, useFlags } from "./lib/sessionFlagsContext";
import { continueCwd, continuePrimer, nowStamp, type Thread } from "./lib/threads";
import { ThreadsProvider, useThreads } from "./lib/threadsContext";
import { COMMAND_PREFIX, LINE_PREFIX } from "./lib/paletteQuery";
import { buildEntries } from "./lib/repoEntries";
import { setWordWrap, subscribeWordWrap, wordWrap } from "./lib/wordWrap";
import { SYSTEM, THEME_LIST, applyTheme, loadTheme, type Theme } from "./lib/theme";
import {
  changesTabLabel,
  cleanStoredTabs,
  pickFrontTab,
  restoreTab,
  storedTabId,
  closingOrder,
  successorTab,
  tabInRepo,
  tabRow,
  toStoredTab,
  type ChatTab,
  type Tab,
} from "./lib/tabs";
import type { ProjectGroup, PullOutcome, RepoInfo, SessionMeta } from "./lib/types";
import {
  applyZoom,
  CLOSE_GUARD_LEFT_OVER,
  closeWindow,
  DEFAULT_ZOOM,
  forceCloseWindow,
  guardClose,
  loadZoom,
  stepZoom,
  toggleFullScreen,
} from "./lib/viewport";
import { listenForOsDrops } from "./lib/dropTargets";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  followActive,
  inSplit,
  makeSplit,
  pairBeside,
  pruneSplit,
  resizeSplitShare,
  splitShown,
  type SessionSplit,
  type SplitKindOf,
} from "./lib/sessionSplit";
import {
  claudeLaunch,
  mintSessionId,
  SESSION_SURFACES,
  type SessionSurface,
} from "./lib/sessionSurface";
import {
  FEEDBACK_DEFAULT,
  FEEDBACK_LEVELS,
  type FeedbackLevel,
} from "./lib/feedback";
import { EFFORT_DEFAULT, EFFORT_LEVELS, type EffortLevel } from "./lib/effort";
import {
  idScope,
  isMainWindow,
  openedForRepo,
  windowLabel,
  windowName,
  windowTint,
} from "./lib/windowScope";

/**
 * Loaded with the first file opened. The editor engine is a third of the code in
 * this app, and a window that only runs sessions never needs it.
 */
const loadFileView = () => import("./panes/FileView");
const FileView = lazy(loadFileView);


/* Persisted keys all come from the catalogue in `lib/persist.ts`, so a reset or
   a migration can enumerate them without grepping for string literals. */
/** How often the rail re-asks which window owns which live session. */
const OWNER_POLL_MS = 2_000;

const WORKSPACE_KEY = KEYS.state.workspaceRoot;
const PERMISSION_MODE_KEY = KEYS.prefs.permissionMode;

/** A tab's own permission mode, when it has one; absent is the app-wide mode. */
const spawnModeOf = (mode: string | undefined): Pick<ChatTab, "permissionMode"> =>
  mode ? { permissionMode: mode } : {};
const MODEL_KEY = KEYS.prefs.model;
const ACTIVE_REPO_KEY = KEYS.state.activeRepo;
const SIDEBAR_VIEW_KEY = KEYS.state.sidebarView;
const TERMINAL_DOCK_KEY = KEYS.state.terminalDock;
const SESSION_SURFACE_KEY = KEYS.prefs.sessionSurface;
const FEEDBACK_KEY = KEYS.prefs.feedback;
const EFFORT_KEY = KEYS.prefs.effort;

/** The left sidebar shows one of these at a time. */
type SidebarView = "explorer" | "search" | "git" | "history" | "prompts";

/** Every view the rail can show, for the stored-value guard. */
const SIDEBAR_VIEWS: SidebarView[] = ["explorer", "search", "git", "history", "prompts"];

/**
 * The activity rail, in order. `hint` is the chord shown in the tooltip, and
 * `id` is the command the View menu reaches the same view through — carried
 * here rather than mapped from `view` at the call site, where a third entry
 * silently fell into whichever branch the ternary had.
 */
const ACTIVITY_ITEMS: {
  view: SidebarView;
  id: string;
  label: string;
  hint: string;
  Glyph: (props: { className?: string }) => React.ReactElement;
}[] = [
  {
    view: "explorer",
    id: ID.explorer,
    label: "Explorer",
    hint: CHORD.explorer,
    Glyph: FilesIcon,
  },
  {
    view: "search",
    id: ID.findReplace,
    label: "Find & Replace",
    hint: CHORD.findReplace,
    Glyph: FindReplaceIcon,
  },
  {
    view: "git",
    id: ID.sourceControl,
    label: "Source Control",
    hint: CHORD.sourceControl,
    Glyph: SourceControlIcon,
  },
  {
    view: "history",
    id: ID.history,
    label: "Git History",
    hint: CHORD.gitHistory,
    Glyph: HistoryIcon,
  },
  {
    view: "prompts",
    id: ID.quickPrompts,
    label: "Prompts",
    hint: CHORD.quickPrompts,
    Glyph: QuickPromptsIcon,
  },
];

/**
 * Shared no-op for callbacks handed to inactive panes.
 *
 * A fresh `() => {}` per render defeats every memo and effect dependency
 * downstream, which is what made all four Tauri listeners rebind per render.
 */
const noop = () => {};

/** What the rail's remote-control button types into its terminal tab. */
const REMOTE_CONTROL_LAUNCH = "claude remote-control";

/**
 * Write down what became of a scheduled prompt's run. The status line is gone by the next
 * message, so the outcome is kept for the prompt's row in the sidebar as well.
 */
function noteRun(id: string, run: RunEntry): void {
  const live = new Set(readPrompts().map((prompt) => prompt.id));
  if (live.has(id)) writeRuns(recordRun(readRuns(), id, run, live));
}

/** How often the prompt schedule is checked. Runs are per minute. */
const SCHEDULE_TICK_MS = 15_000;

/**
 * How often a one-off on its way out is checked for having been sent. Short,
 * because it is still on the list until then, and an app quit in between would
 * run it again at the next launch.
 */
const SENT_CHECK_MS = 250;

/** Floor for the terminal panel, matching the size hook's own minimum. */
const TERMINAL_MIN_HEIGHT = 80;

/** Space the editor keeps above the terminal, however far the divider is dragged. */
const TERMINAL_EDITOR_FLOOR = 140;

/** The same pair for a right-docked panel, where the axis is width. */
const TERMINAL_MIN_WIDTH = 200;
const TERMINAL_CHAT_FLOOR = 320;

/** There is one dashboard, so its tab has a fixed id rather than a minted one. */
const DASHBOARD_TAB = "dashboard";

/**
 * Unique per webview load, so a fresh tab's `new-<n>` id never repeats one the
 * previous load minted: the counter restarts with the page, the chats in Rust
 * do not, and a repeated id attaches to whatever session the old tab became.
 */
const NEW_SESSION_LOAD = Date.now().toString(36);

/**
 * The repo quick-open opened this window for, read once per load: the read
 * consumes it, and StrictMode runs a state initializer twice.
 */
const OPENED_FOR_REPO = openedForRepo();

/**
 * The tab strip as the last run left it, rebuilt synchronously.
 *
 * Called from the `tabs` initializer rather than an effect because the repo
 * seed effect below runs on first commit: an effect-based restore loses that
 * race and the seed mints a duplicate fresh tab before the restored ones land.
 * Restored rows are deduped by id and by session on the way in — openSessionTab
 * dedupes by sessionId so two processes can never append to one transcript,
 * and a store written by a crash mid-update could hold the same session twice.
 * Restored ids always carry a uuid (`toStoredTab` drops unstarted sessions),
 * but the backend outlives a reload and still holds chats under the last
 * load's `new-<n>` ids; `NEW_SESSION_LOAD` is what keeps a fresh tab from
 * minting one of those again and attaching to it.
 */
function loadRestoredTabs(): Tab[] {
  if (!readBoolean(KEYS.prefs.restoreTabs, true)) return [];
  const stored = cleanStoredTabs(
    readJson<unknown[]>(KEYS.state.openTabs, [], Array.isArray),
  );
  const seenIds = new Set<string>();
  const seenSessions = new Set<string>();
  const restored: Tab[] = [];
  for (const entry of stored) {
    const id = storedTabId(entry);
    if (seenIds.has(id)) continue;
    if (entry.kind === "chat") {
      if (seenSessions.has(entry.sessionId)) continue;
      seenSessions.add(entry.sessionId);
    }
    seenIds.add(id);
    restored.push(restoreTab(entry));
  }
  return restored;
}

/**
 * Whether a keystroke landed in a shell, which has a prior claim on some chords.
 *
 * Ctrl+W is readline's delete-word and Ctrl+N is history-forward, so binding
 * them window-wide would break both inside a terminal. The workbench keeps them
 * everywhere else.
 */
function inTerminal(event: KeyboardEvent): boolean {
  return event.target instanceof Element && event.target.closest(".terminal-host") !== null;
}

/**
 * Providers only.
 *
 * The workbench is a sibling of nothing and a child of both, because it is the
 * component that calls `useMenu()` — a provider cannot consume its own context,
 * so the split is what lets the tab strip and the sidebars open menus.
 */
export default function App() {
  return (
    <SessionFlagsProvider>
      <ThreadsProvider>
        <MenuProvider>
          <Workbench />
        </MenuProvider>
      </ThreadsProvider>
    </SessionFlagsProvider>
  );
}

function Workbench() {
  const menu = useMenu();
  /**
   * Read through a ref by the per-tab session-id handlers, which are cached for
   * the life of the tab and would otherwise attach against the thread list as
   * it was when the tab opened.
   */
  const threadsApi = useThreads();
  const threadsApiRef = useRef(threadsApi);
  threadsApiRef.current = threadsApi;
  /**
   * Tabs opened to continue a thread, until the CLI reports their session id.
   * The id does not exist when the tab is made, so this is what carries "this
   * session belongs to that thread" across the gap.
   */
  const threadForTabRef = useRef(new Map<string, { threadId: string; cwd: string }>());
  /** The session overlay, for the retirement sweep: a pin keeps a tab, an
      archive retires one. Read here rather than from `localStorage` so
      archiving a session closes its tab on the spot. */
  const flags = useFlags();
  const [workspaceRoot, setWorkspaceRoot] = useState<string>(
    () => readString(WORKSPACE_KEY),
  );
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  /** Session groups lifted from the sidebar, so quick-open can rank by recency. */
  const [sessionGroups, setSessionGroups] = useState<ProjectGroup[]>([]);
  const wrapping = useSyncExternalStore(subscribeWordWrap, wordWrap, wordWrap);
  const blaming = useSyncExternalStore(subscribeBlame, blameShown, blameShown);
  /** The palette's opening text, or null while it is shut. */
  const [palette, setPalette] = useState<string | null>(null);
  /** A chord's second press closes what the first opened; another chord's changes it. */
  const togglePalette = useCallback(
    (prefix: string) => setPalette((open) => (open === prefix ? null : prefix)),
    [],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  /** Settings on its Accounts section, for the Usage header's switcher. Stable: StatusPanel is memoised. */
  const manageAccounts = useCallback(() => {
    setSettingsSection("accounts");
    setSettingsOpen(true);
  }, []);
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  const [permissionMode, setPermissionMode] = useState(
    () => readString(PERMISSION_MODE_KEY, "acceptEdits"),
  );
  /** `--model` alias new panes spawn with; "default" leaves the flag off. */
  const [modelAlias, setModelAlias] = useState(() => readString(MODEL_KEY, "default"));
  /**
   * How much of a turn the chat pane narrates while it runs.
   *
   * Lives here rather than in each pane for the same reason the model alias does:
   * it is one opinion about how you want to work, and picking it in the pane you
   * are looking at is meant to be the answer for the next pane too.
   */
  const [feedback, setFeedback] = useState<FeedbackLevel>(() =>
    readEnum<FeedbackLevel>(FEEDBACK_KEY, FEEDBACK_LEVELS, FEEDBACK_DEFAULT),
  );
  /** Thinking effort new panes spawn with, shared like the model alias. */
  const [effort, setEffort] = useState<EffortLevel>(() =>
    readEnum<EffortLevel>(EFFORT_KEY, EFFORT_LEVELS, EFFORT_DEFAULT),
  );
  /**
   * What a session tab holds: this app's chat pane, or `claude` in a pty.
   *
   * A preference rather than a per-repo flag — it is a statement about which
   * program you want to be talking to, and that does not change between trees.
   * It decides the surface of the *next* session only: every tab records the one
   * it was opened with, because re-pointing a tab already holding a live process
   * at a different renderer would orphan it.
   */
  const [sessionSurface, setSessionSurface] = useState<SessionSurface>(() =>
    readEnum<SessionSurface>(SESSION_SURFACE_KEY, SESSION_SURFACES, "chat"),
  );
  useEffect(() => {
    writeString(SESSION_SURFACE_KEY, sessionSurface);
  }, [sessionSurface]);
  /**
   * Mirror of the preference, for the callbacks that must keep a stable identity.
   *
   * `openSessionTab` is one: the memoised sidebar panes take it as a prop, and
   * rebuilding it whenever a setting changes would re-render them for nothing.
   */
  const surfaceRef = useRef(sessionSurface);
  useEffect(() => {
    surfaceRef.current = sessionSurface;
  }, [sessionSurface]);
  /**
   * Whether the last run's tabs come back on launch.
   *
   * Gates only the read in the tab initialisers below — the strip is recorded
   * either way, so switching this back on restores the run before, not an
   * empty strip frozen from whenever it was switched off.
   */
  const [restoreTabs, setRestoreTabs] = useState(() =>
    readBoolean(KEYS.prefs.restoreTabs, true),
  );
  useEffect(() => {
    writeBoolean(KEYS.prefs.restoreTabs, restoreTabs);
  }, [restoreTabs]);
  /**
   * Whether the app fetches on its own to notice upstream commits.
   *
   * A preference because it is the only thing here that reaches the network
   * without being asked to. Off leaves the branch chip in place and reading
   * refs — it just never learns anything the user's own `git fetch` has not
   * already written down.
   */
  const [upstreamWatch, setUpstreamWatch] = useState(() =>
    readBoolean(KEYS.prefs.upstreamWatch, true),
  );
  useEffect(() => {
    writeBoolean(KEYS.prefs.upstreamWatch, upstreamWatch);
  }, [upstreamWatch]);
  /**
   * Whether the app asks GitHub on its own whether there is a newer release.
   *
   * The second and last thing here that reaches the network unprompted, and the
   * only one that leaves the machine. Off still leaves Help ▸ Check for Updates
   * working: that one is a request, not a poll.
   */
  const [updateCheck, setUpdateCheck] = useState(() =>
    readBoolean(KEYS.prefs.updateCheck, true),
  );
  useEffect(() => {
    writeBoolean(KEYS.prefs.updateCheck, updateCheck);
  }, [updateCheck]);
  /**
   * Whether a session that wants you raises a desktop notification.
   *
   * The rail knows every status to the second, but it cannot reach past the
   * window — and a session going `awaiting` while you are in another app is
   * precisely the case this workbench exists for. On by default for that
   * reason; `alertTurnDone` covers clean ends and is off, because on a machine
   * running eight sessions that one fires constantly and `pendingReview`
   * already carries it without interrupting anyone.
   */
  const [alertNeedsYou, setAlertNeedsYou] = useState(() =>
    readBoolean(KEYS.prefs.alertNeedsYou, DEFAULT_ALERT_PREFS.needsYou),
  );
  useEffect(() => {
    writeBoolean(KEYS.prefs.alertNeedsYou, alertNeedsYou);
  }, [alertNeedsYou]);
  const [alertTurnDone, setAlertTurnDone] = useState(() =>
    readBoolean(KEYS.prefs.alertTurnDone, DEFAULT_ALERT_PREFS.turnDone),
  );
  useEffect(() => {
    writeBoolean(KEYS.prefs.alertTurnDone, alertTurnDone);
  }, [alertTurnDone]);
  /**
   * The update chip's own action, published upward.
   *
   * Same shape as `terminalActions` below and for the same reason: the check
   * belongs to the component holding the release state, and the Help menu has
   * to be able to reach it.
   */
  const updateActions = useRef<UpdateActions | null>(null);
  const registerUpdateActions = useCallback((actions: UpdateActions | null) => {
    updateActions.current = actions;
  }, []);
  /**
   * Bumped when something outside Source Control changes the repo.
   *
   * Only a pull from the status bar, so far. The pane is the source of truth for
   * its own writes and re-reads after each of them; this is for the writes that
   * happen somewhere it cannot see.
   */
  const [gitRefresh, setGitRefresh] = useState(0);
  const bumpGitRefresh = useCallback(() => setGitRefresh((token) => token + 1), []);
  /** Live facts lifted out of the chat pane for the status panel. */
  const [chatStats, setChatStats] = useState<ChatStats>({
    sessionId: null,
    model: null,
    contextTokens: 0,
    costUsd: null,
    title: null,
  });
  // A window opened from quick-open for a repo starts there, over whatever
  // repo its reused label last had.
  const [activeRepo, setActiveRepo] = useState<string>(
    () => OPENED_FOR_REPO || readString(ACTIVE_REPO_KEY),
  );

  const [tabs, setTabs] = useState<Tab[]>(loadRestoredTabs);
  const [activeTab, setActiveTab] = useState(() => {
    // Checked against the list actually restored above: `currentTab` has no
    // fallback branch, so a dangling id — the diff tab dropped at save time, a
    // corrupt row dropped at load, the "New session" tab toStoredTab refuses —
    // would leave the centre pane blank. The fallback must never settle on a
    // tab from a non-active repo: such a tab would be visible for the first
    // commit, and ChatPane's warm latch fires on that commit — before the
    // repo-seed effect below can re-focus — spawning a background `claude` and
    // reading its transcript at boot for a tab the strip does not even show.
    const remembered = readString(KEYS.state.activeTab);
    // Repo-checked as well as existence-checked: the remembered tab may belong
    // to a repo other than the one also being restored, and the seed effect
    // only re-focuses on the first commit — one frame with a pane in front of a
    // strip that does not list it.
    if (tabs.some((tab) => tab.id === remembered && tabInRepo(tab, activeRepo))) {
      return remembered;
    }
    const fallback = tabs.find((tab) => tabInRepo(tab, activeRepo));
    return fallback?.id ?? "";
  });
  /**
   * Restored chat tabs that have not been looked at since boot.
   *
   * The Firefox lazy-tab trade: a cold pane mounts but spawns no `claude`
   * process and reads no transcript until its first activation, so eight
   * restored tabs cost the strip eight labels at boot instead of eight CLIs
   * and eight transcript reads. Never persisted — coldness is a fact about
   * this run (this tab has not been shown since launch), not a preference;
   * written to disk it would survive into a run where the tab had been front
   * and centre for hours.
   */
  const [coldTabs, setColdTabs] = useState<Set<string>>(
    () => new Set(tabs.filter((tab) => tab.kind === "chat").map((tab) => tab.id)),
  );
  /**
   * Bumped when the tab in front changes, for the terminal panes in the strip.
   *
   * Two things happen on exactly that event and nothing else: a pane that was
   * `display: none` has a measurable box again and its last `fit()` was a no-op
   * against a zero one, and the pane the user just picked should hold the caret
   * so what they type reaches `claude` rather than nothing. One counter, because
   * one event.
   */
  const [tabActivation, setTabActivation] = useState(0);
  // Warming is one-way: the first activation pays the spawn and the transcript
  // read, and nothing puts a pane back to sleep — ChatPane's own latch is
  // monotonic for the same reason.
  useEffect(() => {
    setTabActivation((token) => token + 1);
    setColdTabs((current) => {
      if (!current.has(activeTab)) return current;
      const next = new Set(current);
      next.delete(activeTab);
      return next;
    });
  }, [activeTab]);
  /**
   * Every tab that has been in front this run, newest first.
   *
   * A ref and not state: nothing renders from it. It exists so closing the
   * front tab lands on the one you were reading before it rather than on
   * whatever sits leftmost in the strip — the strip's order is drag order, and
   * has nothing to do with where you just were. Not persisted, for the same
   * reason `coldTabs` is not: "where I was" is a fact about this run, and the
   * restored `activeTab` seeds it on mount when this effect first fires.
   */
  const tabHistoryRef = useRef<string[]>([]);
  useEffect(() => {
    if (!activeTab) return;
    tabHistoryRef.current = [
      activeTab,
      ...tabHistoryRef.current.filter((id) => id !== activeTab),
    ];
  }, [activeTab]);
  // Written through on every commit rather than from inside the setTabs
  // updaters: React may run an updater twice (the claudeKill in forceCloseTab
  // was moved outside for exactly that reason), and an effect only sees
  // committed state. Riding on [tabs] also catches the session-id write-back
  // in handleSessionId and the resumeFile back-fill below without either
  // knowing about persistence, so a restart just after the CLI announces its
  // uuid still resumes instead of respawning fresh and orphaning the
  // transcript. The pair is written together so a restored activeTab always
  // points into the list it was stored with. `flatMap` because
  // `filter(Boolean)` does not narrow `(StoredTab | null)[]` in TypeScript.
  useEffect(() => {
    writeJson(
      KEYS.state.openTabs,
      tabs.flatMap((tab) => {
        const stored = toStoredTab(tab);
        return stored ? [stored] : [];
      }),
    );
    writeString(KEYS.state.activeTab, activeTab);
  }, [tabs, activeTab]);
  /**
   * Paths whose editor holds unsaved changes, for the tab mark and the close
   * guard. Keyed by path because that is what the editor knows; a file tab's id
   * is `file:<path>`, so the two map onto each other without bookkeeping.
   */
  const [dirtyFiles, setDirtyFiles] = useState<Record<string, boolean>>({});
  /** Newest process notice, shown in the status bar instead of the transcript. */
  const [systemMessage, setSystemMessage] = useState<string | null>(null);
  /** Technical transport state of the front chat, for the status bar. */
  const [phase, setPhase] = useState("idle");
  /** The session debug drawer, toggled from the status bar's phase chip. */
  const [debugOpen, setDebugOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  /**
   * Where an editor should put its caret, from a search result that was clicked.
   *
   * Carries a `nonce` because the interesting case is clicking two matches in
   * the same file: the path and even the line can repeat, and without something
   * that always changes the editor's effect would not re-run and the second
   * click would do nothing. Deliberately not part of the tab — a tab is
   * persisted, and where you last jumped to is not worth restoring.
   */
  const [reveal, setReveal] = useState<
    (MatchTarget & { path: string; nonce: number }) | null
  >(null);
  const revealCounter = useRef(0);

  /** Session id of the chat tab currently in front, for the status panel. */
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  /** Makes each fresh tab id unique, so a new session never reuses a chat id. */
  const newSessionCounter = useRef(0);

  /**
   * What the notification listener needs to know, kept in a ref.
   *
   * Not closed over: the subscription below must be built once and never torn
   * down, because the gap between an unlisten and its replacement is exactly
   * where a transition goes missing — and both of these inputs change often
   * (every preference toggle, every switch of the chat tab in front).
   */
  const alertContext = useRef<{ prefs: AlertPrefs; activeSessionId: string | null }>({
    prefs: DEFAULT_ALERT_PREFS,
    activeSessionId: null,
  });
  useEffect(() => {
    alertContext.current = {
      prefs: { needsYou: alertNeedsYou, turnDone: alertTurnDone },
      activeSessionId: liveSessionId,
    };
  }, [alertNeedsYou, alertTurnDone, liveSessionId]);

  /**
   * Desktop notifications for the sessions you are not looking at.
   *
   * Rust decides what happened and hands it to exactly one window; this decides
   * whether you want to hear it (see `src/lib/alerts.ts`) and asks the backend
   * to say it. `document.hasFocus()` is read at delivery rather than tracked,
   * since it is only ever needed at this instant.
   */
  useEffect(() => {
    const unlisten = onSessionTransition((transition) => {
      const { prefs, activeSessionId } = alertContext.current;
      if (!shouldAlert(transition, prefs, { focused: document.hasFocus(), activeSessionId })) {
        return;
      }
      const { title, body } = alertText(transition);
      void postNotification(title, body).catch((error: unknown) => {
        // A desktop with no notification daemon is a real configuration, and
        // it must cost the toast rather than the listener.
        console.warn("notification failed", error);
      });
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  /**
   * Terminal visibility per repo root, persisted.
   *
   * TerminalPanel already keys its shells by repo precisely so a hidden repo's
   * shells stay alive; one shared boolean was the missing half of that split —
   * hiding the panel to read a chat in one repo blanked the terminal in every
   * other. A repo with no entry opens with a terminal showing, as the old
   * single boolean always did.
   */
  const [terminalOpen, setTerminalOpen] = useState<Record<string, boolean>>(
    () => readBoolMap(KEYS.state.terminalOpen),
  );
  const terminalVisible = terminalOpen[activeRepo] ?? true;
  useEffect(() => {
    // The "" entry is the no-repo window's flag (see showTerminal below): it
    // must work while the run lasts and mean nothing after it, so it is
    // stripped here rather than persisted.
    const persistable = { ...terminalOpen };
    delete persistable[""];
    writeJson(KEYS.state.terminalOpen, persistable);
  }, [terminalOpen]);
  /**
   * Explicit collapse, mirroring `terminalVisible`.
   *
   * The old Ctrl+B fed a delta into a setter clamped to [160,700], so the first
   * press pinned 160 and every later press recomputed 160 — and a 0 width must
   * never be persisted, since the size loader rejects it and resets to 300.
   */
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  /**
   * Which left view is showing.
   *
   * Stacked, the tree and the SCM pane each got a dozen rows on a laptop and
   * neither was readable, so they are tabs and only one is visible at a time.
   */
  const [sidebarView, setSidebarView] = useState<SidebarView>(() =>
    readEnum<SidebarView>(SIDEBAR_VIEW_KEY, SIDEBAR_VIEWS, "explorer"),
  );
  useEffect(() => {
    writeString(SIDEBAR_VIEW_KEY, sidebarView);
  }, [sidebarView]);
  /**
   * Bumped whenever the find view is deliberately revealed, so it takes the
   * caret the way the chord in every editor does.
   *
   * A token rather than a "is this view active" flag: pressing the chord with
   * the view already open has to focus the box again, and nothing about the
   * layout changes on that press for a flag to notice.
   */
  const [searchFocus, setSearchFocus] = useState(0);
  const focusSearch = useCallback(() => setSearchFocus((token) => token + 1), []);
  /** The folder the explorer last asked the find view to narrow to. */
  const [searchScope, setSearchScope] = useState<{ dir: string; nonce: number } | null>(null);
  /**
   * Rail click: switch views, or collapse when the view is already showing.
   *
   * Same as VSCode — the rail button for the open view is the collapse toggle,
   * and any other button both switches and reveals.
   */
  const toggleSidebarView = useCallback(
    (view: SidebarView) => {
      const collapsing = sidebarView === view && !leftCollapsed;
      setLeftCollapsed(collapsing);
      setSidebarView(view);
      // Revealing the find view is what asks for the caret; collapsing it is not.
      if (view === "search" && !collapsing) focusSearch();
    },
    [sidebarView, leftCollapsed, focusSearch],
  );
  /** Explorer "Find in Folder": the find view, narrowed to `dir`, caret in the box. */
  const searchIn = useCallback(
    (dir: string) => {
      setSearchScope((current) => ({ dir, nonce: (current?.nonce ?? 0) + 1 }));
      setLeftCollapsed(false);
      setSidebarView("search");
      focusSearch();
    },
    [focusSearch],
  );
  const [refitToken, setRefitToken] = useState(0);
  /**
   * Which edge the terminal panel sits on.
   *
   * Only a `flex-direction` and which axis the stored size applies to: the panel
   * keeps its place in the tree either way, because moving it would unmount it
   * and its cleanup kills every shell behind it.
   */
  const [terminalDock, setTerminalDock] = useState<TerminalDock>(() =>
    readEnum<TerminalDock>(TERMINAL_DOCK_KEY, ["bottom", "right"], "bottom"),
  );
  useEffect(() => {
    writeString(TERMINAL_DOCK_KEY, terminalDock);
    // The panel's box changes shape, so every grid in it has to be re-fitted.
    setRefitToken((token) => token + 1);
  }, [terminalDock]);

  /** The two Help sheets. Neither holds state worth keeping while closed. */
  const [aboutOpen, setAboutOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  /** Webview zoom, remembered between runs and applied on boot. */
  const [zoom, setZoom] = useState(() => loadZoom());
  useEffect(() => {
    void applyZoom(zoom);
    // A zoom change resizes every cell in the terminal grid.
    setRefitToken((token) => token + 1);
  }, [zoom]);

  // Files dragged in from the desktop. One listener for the window: the event
  // carries a position, and the pane under it (a chat) takes the paths.
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void listenForOsDrops()
      .then((unlisten) => {
        if (gone) unlisten();
        else off = unlisten;
      })
      .catch(() => {});
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  /**
   * The terminal panel's own actions, published upward.
   *
   * New/split/close live in `TerminalPanel` with the state they mutate, but the
   * Terminal menu has to reach them — so the panel hands them over rather than
   * having its tab bookkeeping lifted up here.
   */
  const terminalActions = useRef<TerminalActions | null>(null);
  const registerTerminalActions = useCallback((actions: TerminalActions | null) => {
    terminalActions.current = actions;
  }, []);

  /**
   * Reveal the panel and refit it, for a terminal chord pressed while hidden.
   *
   * Every write here and below touches the ACTIVE repo's entry only. With no
   * repo discovered the entry lands under "", deliberately: an empty workspace
   * still shows the panel, and it must stay hideable there — the old single
   * boolean always was. That flag lives only in state; the persist effect
   * above strips it, since a flag under "" is garbage that would outlive the
   * run.
   */
  /**
   * `claude remote-control` in a terminal tab of its own, in the repo in front.
   *
   * The CLI's own server mode rather than anything mangouste speaks: a chat
   * pane is a `--print` process, which has no remote-control bridge, and the
   * terminal is where the CLI's login prompts and its session URL already work.
   * A second click brings back the tab already running it.
   */
  const startRemoteControl = useCallback(() => {
    if (!activeRepo || !terminalActions.current) {
      setSystemMessage("Open a repo first: remote control runs in its terminal.");
      return;
    }
    terminalActions.current.runInTab(REMOTE_CONTROL_LAUNCH, "remote");
  }, [activeRepo]);

  const showTerminal = useCallback(() => {
    setTerminalOpen((current) =>
      current[activeRepo] === true ? current : { ...current, [activeRepo]: true },
    );
    setRefitToken((token) => token + 1);
  }, [activeRepo]);

  /** Ctrl+`, the titlebar button and the menus all go through this. */
  const toggleTerminal = useCallback(() => {
    setTerminalOpen((current) => ({
      ...current,
      // Absent means "never touched", which the derived read above renders as
      // open — so the first toggle of a fresh repo must hide, not show.
      [activeRepo]: !(current[activeRepo] ?? true),
    }));
    setRefitToken((token) => token + 1);
  }, [activeRepo]);

  /**
   * The panel's own close button. Hidden is not unmounted, so this only flips
   * the active repo's flag; hiding needs no refit.
   */
  const hideTerminal = useCallback(() => {
    setTerminalOpen((current) =>
      current[activeRepo] === false ? current : { ...current, [activeRepo]: false },
    );
  }, [activeRepo]);

  /**
   * Re-fit on a hidden→shown flip of the derived visibility, however caused.
   *
   * Switching repos can take the panel from hidden to shown without any of the
   * show/toggle paths running, and a `display: none` box has no measurable
   * size, so without this the grids come back fitted to a zero box.
   * TerminalPanel's own showToken covers a pane going visible inside an
   * already-open panel — not the panel itself. The previous value lives in a
   * ref so a repo switch that leaves visibility alone bumps nothing.
   */
  const wasTerminalVisible = useRef(terminalVisible);
  useEffect(() => {
    const was = wasTerminalVisible.current;
    wasTerminalVisible.current = terminalVisible;
    if (!was && terminalVisible) setRefitToken((token) => token + 1);
  }, [terminalVisible]);

  const [leftWidth, resizeLeft] = usePersistentSize(KEYS.state.leftWidth, 300, 160, 700);
  const [rightWidth, resizeRight] = usePersistentSize(KEYS.state.rightWidth, 300, 180, 700);
  // Third element, not the hook's own `resize`: the panel is clamped against the
  // live column height below, which the hook's fixed [80,900] range cannot see.
  const [terminalHeight, , setTerminalHeight] = usePersistentSize(
    KEYS.state.terminalHeight,
    260,
    80,
    900,
  );
  // A separate key, so each dock remembers the size it was last dragged to
  // rather than inheriting a height that means nothing as a width.
  const [terminalWidth, , setTerminalWidth] = usePersistentSize(
    KEYS.state.terminalWidth,
    420,
    200,
    1200,
  );
  /** The box the terminal panel shares with the editor, for that clamp. */
  const centerBody = useRef<HTMLDivElement>(null);

  /** The floor and the setter for whichever axis the dock is measured on. */
  const terminalAxis = useCallback(
    () =>
      terminalDock === "right"
        ? { min: TERMINAL_MIN_WIDTH, setSize: setTerminalWidth }
        : { min: TERMINAL_MIN_HEIGHT, setSize: setTerminalHeight },
    [terminalDock, setTerminalWidth, setTerminalHeight],
  );

  /**
   * Largest panel size that still leaves the editor something.
   *
   * A stored height taller than the window used to push the panel straight past
   * the bottom of the workbench, which clips at the status bar — so the terminal
   * looked like it ran underneath it, with its last rows unreachable.
   */
  const terminalLimit = useCallback(() => {
    const body = centerBody.current;
    return terminalDock === "right"
      ? Math.max(TERMINAL_MIN_WIDTH, (body?.clientWidth ?? 0) - TERMINAL_CHAT_FLOOR)
      : Math.max(TERMINAL_MIN_HEIGHT, (body?.clientHeight ?? 0) - TERMINAL_EDITOR_FLOOR);
  }, [terminalDock]);

  // Both docks grow the panel as the divider is dragged *towards* the editor,
  // so the delta is subtracted either way — left for a width, up for a height.
  const dragTerminal = useCallback(
    (delta: number) => {
      const limit = terminalLimit();
      const { min, setSize } = terminalAxis();
      setSize((current) => Math.min(Math.max(current - delta, min), limit));
      setRefitToken((token) => token + 1);
    },
    [terminalLimit, terminalAxis],
  );

  // Re-clamp when the window resizes, since the limit moves with it.
  useEffect(() => {
    const body = centerBody.current;
    if (!body) return;
    const { setSize } = terminalAxis();
    const clamp = () => {
      const limit = terminalLimit();
      setSize((current) => (current > limit ? limit : current));
    };
    clamp();
    const observer = new ResizeObserver(clamp);
    observer.observe(body);
    return () => observer.disconnect();
  }, [terminalLimit, terminalAxis]);

  /* ---------- X11 selection behaviour ---------- */

  useEffect(() => installPrimarySelectionBridge(), []);

  // WebKitGTK binds no key to a field's undo stack.
  useEffect(() => installUndoKeys(), []);

  // Stamp the stored theme before first paint so there is no dark/light flash.
  useEffect(() => applyTheme(theme), [theme]);

  /**
   * Paint this window in its own colour.
   *
   * Two windows onto the same repos look identical, and which one a session
   * belongs to is not cosmetic here — it is the window that will answer its
   * permission prompts and the one whose close ends it. The status bar is
   * already the accent bar, so tinting that is the whole marker. Written once
   * as an inline custom property: it is mixed *with* `--accent`, so it follows
   * the theme without being recomputed when the theme changes.
   */
  useEffect(() => {
    document.documentElement.style.setProperty("--window-accent", windowTint(windowLabel()));
  }, []);

  useEffect(() => {
    writeString(PERMISSION_MODE_KEY, permissionMode);
  }, [permissionMode]);

  useEffect(() => {
    writeString(MODEL_KEY, modelAlias);
  }, [modelAlias]);

  useEffect(() => {
    writeString(FEEDBACK_KEY, feedback);
  }, [feedback]);

  useEffect(() => {
    writeString(EFFORT_KEY, effort);
  }, [effort]);

  /* ---------- workspace discovery ---------- */

  useEffect(() => {
    if (workspaceRoot) return;
    void homeDir().then((home) => {
      if (home) setWorkspaceRoot(`${home}/workspace`);
    });
  }, [workspaceRoot]);

  /** For `~/` paths clicked in a preview; null until the backend answers. */
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    void homeDir().then(setHome).catch(() => {});
  }, []);

  useEffect(() => {
    if (!workspaceRoot) return;
    writeString(WORKSPACE_KEY, workspaceRoot);
    // Two scans can answer out of order. One for a root no longer set would
    // leave its repos listed under the new one, and in the caches below.
    let cancelled = false;
    void discoverRepos(workspaceRoot)
      .then((found) => {
        if (cancelled) return;
        // Before the git rows below: a plain directory is a repo too, as far as
        // a session started in one is concerned.
        for (const repo of found) aliasRepoRoot(repo.physical, repo.path);
        const git = found.filter((repo) => repo.isGit);
        // A directory holding a `.git` is its own worktree root, so the picker's
        // rows never need a `rev-parse` when clicked and a switch lands on the
        // click's own tick.
        for (const repo of git) rememberRepoRoot(repo.path, repo.path);
        setRepos(git);
      })
      .catch(() => {
        if (!cancelled) setRepos([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);

  // Fall back to the first discovered repo when nothing is remembered.
  useEffect(() => {
    if (activeRepo || repos.length === 0) return;
    setActiveRepo(repos[0].path);
  }, [repos, activeRepo]);

  useEffect(() => {
    if (activeRepo) writeString(ACTIVE_REPO_KEY, activeRepo);
  }, [activeRepo]);

  /**
   * Which window is running each live session, for the dot in the rail.
   *
   * Polled rather than pushed: ownership only changes when a chat starts or
   * ends, both of which are rare enough that a slow tick is cheaper than an
   * event per window per chat, and a dot that is two seconds stale costs
   * nothing. The authoritative answer for a *click* is asked for on the click
   * itself — this map only decides what is drawn.
   */
  const [sessionOwners, setSessionOwners] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let stopped = false;
    const scan = async () => {
      let statuses;
      let terminals;
      try {
        [statuses, terminals] = await Promise.all([claudeStatus(), ptyList()]);
      } catch {
        return;
      }
      if (stopped) return;
      const next = new Map<string, string>();
      for (const status of statuses) {
        if (status.alive && status.sessionId) next.set(status.sessionId, status.owner);
      }
      // A session on the terminal surface is `claude` typed into a pty, which
      // the chat manager never sees: its owner is the window holding the pty.
      for (const terminal of terminals) {
        if (terminal.alive && terminal.sessionId) next.set(terminal.sessionId, terminal.owner);
      }
      // Replaced only when something actually moved: the rail is memoised on
      // this map, and a fresh Map every tick would re-render every row.
      setSessionOwners((current) =>
        current.size === next.size &&
        [...next].every(([session, owner]) => current.get(session) === owner)
          ? current
          : next,
      );
    };
    void scan();
    const timer = setInterval(() => void scan(), OWNER_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  const handleGroups = useCallback((groups: ProjectGroup[]) => {
    setSessionGroups(groups);
    // Resolve the roots the sidebar's rows would ask for while nobody is
    // waiting on them. A scan runs on a poll and the cache skips paths it
    // already holds, so this is one `rev-parse` per project ever, not per scan.
    warmRepoRoots(groups.flatMap((group) => [group.cwd, ...group.sessions.map((s) => s.cwd ?? "")]));
  }, []);

  /**
   * Record the uuid a tab's process reported.
   *
   * A tab opened as "New session" has no uuid until the CLI announces one; once
   * it does, the tab can be matched by the sidebar and labelled with its title.
   */
  const handleSessionId = useCallback((tabId: string, sessionId: string) => {
    setTabs((current) =>
      current.map((tab) =>
        tab.kind === "chat" && tab.id === tabId && tab.sessionId !== sessionId
          ? tab.forkFrom
            ? // The fork has its own id now. The parent's transcript was only
              // ever the history it opened on; resuming from here is the fork.
              { ...tab, sessionId, forkFrom: undefined, resumeFile: null }
            : { ...tab, sessionId }
          : tab,
      ),
    );
    // A scheduled run was written down before its session had a name.
    const named = attachSession(readRuns(), tabId, sessionId);
    if (named) writeRuns(named);
  }, []);

  const handleChatStats = useCallback(
    (next: Omit<ChatStats, "title">) =>
      setChatStats((current) =>
        // The pane reports on every assistant frame; bail out when nothing
        // moved, or each streaming frame re-renders the whole app.
        current.sessionId === next.sessionId &&
        current.model === next.model &&
        current.contextTokens === next.contextTokens &&
        current.costUsd === next.costUsd
          ? current
          : { ...current, ...next },
      ),
    [],
  );

  /** Mirror of `activeTab` for callbacks that must keep a stable identity. */
  const activeTabRef = useRef(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  /**
   * The same mirror for the tab list, so the retirement sweep below can read it
   * without listing `tabs` as a dependency — a sweep that closes tabs would
   * otherwise re-arm itself on its own result.
   */
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  /**
   * What the retirement sweep cannot read off a transcript: when each tab was
   * last handed a turn, when it was last on screen, and which composers hold
   * something typed. Refs, because nothing renders from them, and never stored,
   * so the tabs a launch restores start with none of it and the launch sweep
   * still clears the old ones.
   */
  const handedAtRef = useRef(new Map<string, number>());
  const leftAtRef = useRef(new Map<string, number>());
  const draftTabsRef = useRef(new Set<string>());
  /** Stable, so the composer's reporting effect does not re-run per render. */
  const handleHasDraft = useCallback((tabId: string, hasDraft: boolean) => {
    if (hasDraft) draftTabsRef.current.add(tabId);
    else draftTabsRef.current.delete(tabId);
  }, []);
  /** Turns on their way to a pane, by tab id. See `deliverDirect`. */
  const [directRequests, setDirectRequests] = useState<Record<string, DirectRequest[]>>({});
  /** One-offs handed to a pane that has not sent them yet, by `attemptKey`. */
  const inFlightRef = useRef(new Map<string, InFlight>());

  /**
   * Coarse status per chat tab, for its dot.
   *
   * Held here rather than in each pane because one extra state lives on top of
   * what a pane can know: a turn that ended while you were on another tab is
   * held at `pendingReview` until you look at it. The pane only ever says
   * "finished" — whether that is worth flagging depends on where you were.
   */
  const [tabStatus, setTabStatus] = useState<Record<string, string>>({});

  /** Stable per-tab onSessionId handlers, so ChatPane props never churn. */
  const sessionIdHandlersRef = useRef(new Map<string, (sessionId: string) => void>());
  const sessionIdHandlerFor = useCallback(
    (tabId: string) => {
      const handlers = sessionIdHandlersRef.current;
      let handler = handlers.get(tabId);
      if (!handler) {
        handler = (sessionId: string) => {
          handleSessionId(tabId, sessionId);
          const pending = threadForTabRef.current.get(tabId);
          if (pending) {
            threadForTabRef.current.delete(tabId);
            void threadsApiRef.current.addMember(pending.threadId, {
              id: sessionId,
              added: nowStamp(),
              cwd: pending.cwd,
              // The CLI names the session after its first turn; the rail shows
              // that name once the scan has it, and this is only the fallback.
              title: "continued",
            });
          }
          if (tabId === activeTabRef.current) setLiveSessionId(sessionId);
        };
        handlers.set(tabId, handler);
      }
      return handler;
    },
    [handleSessionId],
  );

  /* ---------- tabs ---------- */

  /** Stable per-tab onStatus handlers, for the same reason as onSessionId. */
  const statusHandlersRef = useRef(new Map<string, (status: string) => void>());
  const statusHandlerFor = useCallback((tabId: string) => {
    const handlers = statusHandlersRef.current;
    let handler = handlers.get(tabId);
    if (!handler) {
      handler = (status: string) =>
        setTabStatus((current) => {
          const previous = current[tabId];
          // Every turn end is flagged, the open tab's included: being the open
          // tab is not proof you saw it. Switching to the tab or clicking its
          // sidebar row (`markTabsRead`) clears it. `pendingReview` counts as
          // live here so a second "finished" report cannot clear it.
          const wasLive =
            previous === "active" || previous === "awaiting" || previous === "pendingReview";
          const next = status === "finished" && wasLive ? "pendingReview" : status;
          return next === previous ? current : { ...current, [tabId]: next };
        });
      handlers.set(tabId, handler);
    }
    return handler;
  }, []);

  // Looking at a tab is what marks it read.
  useEffect(() => {
    if (!activeTab) return;
    setTabStatus((current) =>
      current[activeTab] === "pendingReview"
        ? { ...current, [activeTab]: "finished" }
        : current,
    );
  }, [activeTab]);

  /**
   * Clear the tab dot of every tab holding `sessionId`.
   *
   * A turn that ends on the tab already open stays flagged until you click its
   * row in the sidebar. Activating a tab still clears it (effect above), but
   * that never fires for the tab you are already on, so this is the only way
   * that one gets read.
   */
  const markTabsRead = useCallback((sessionId: string) => {
    setTabStatus((current) => {
      const read = tabsRef.current.filter(
        (tab) =>
          tab.kind === "chat" &&
          tab.sessionId === sessionId &&
          current[tab.id] === "pendingReview",
      );
      if (read.length === 0) return current;
      return { ...current, ...Object.fromEntries(read.map((tab) => [tab.id, "finished"])) };
    });
  }, []);

  /**
   * Every chat pane in the window, not just the active repo's.
   *
   * Filtering by `activeRepo` here unmounted the other repo's panes, and a pane
   * unmount is a transcript loss: `spawn` clears `items` and can only rehydrate
   * from `resumeFile`, which a fresh "New session" tab never has. The strip
   * (below) is what hides other repos; the panes stay mounted and keep
   * streaming, exactly as they already do across a tab switch.
   */
  const chatTabs = useMemo(
    () => tabs.filter((tab): tab is ChatTab => tab.kind === "chat"),
    [tabs],
  );

  /** Same treatment as `chatTabs`: these panes hold state worth keeping alive. */
  const fileTabs = useMemo(
    () =>
      tabs.filter(
        (tab): tab is Extract<Tab, { kind: "file" }> => tab.kind === "file",
      ),
    [tabs],
  );

  /**
   * And the same again for history: a loaded page, a typed filter and the
   * commit that was selected are all worth more than the memory a hidden pane
   * costs, and re-reading them is a `git log` over the whole repo.
   */
  const historyTabs = useMemo(
    () =>
      tabs.filter(
        (tab): tab is Extract<Tab, { kind: "history" }> => tab.kind === "history",
      ),
    [tabs],
  );

  /* ---------- renaming ---------- */

  /** Fresh titles shown immediately, before the sidebar scan catches up. */
  const [titleOverrides, setTitleOverrides] = useState<Record<string, string>>({});
  /** Chat tab whose label is currently an input, with the draft text. */
  const [renaming, setRenaming] = useState<{
    id: string;
    sessionId: string;
    value: string;
  } | null>(null);
  /** Enter/Escape resolve the edit before the input's trailing blur fires;
      this flag stops that blur from committing (or resurrecting) the draft. */
  const renameDoneRef = useRef(false);

  // Drop overrides the scan has caught up with, so a later rename from
  // elsewhere (CLI `/rename`) is not shadowed by a stale local value.
  useEffect(() => {
    setTitleOverrides((current) => {
      let changed = false;
      const next = { ...current };
      for (const group of sessionGroups) {
        for (const session of group.sessions) {
          if (next[session.id] && session.title === next[session.id]) {
            delete next[session.id];
            changed = true;
          }
        }
      }
      return changed ? next : current;
    });
  }, [sessionGroups]);

  const commitRename = useCallback((sessionId: string, value: string) => {
    setRenaming(null);
    const title = value.trim();
    if (!title) return;
    setTitleOverrides((current) => ({ ...current, [sessionId]: title }));
    renameSession(sessionId, title).catch(() => {
      setTitleOverrides((current) => {
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      setSystemMessage("rename failed: could not write the transcript");
    });
  }, []);

  /** A chat tab's label is its session title, resolved from the sidebar scan.
   *  Never the last prompt: a session is named by its `ai-title` (derived at
   *  start, upgraded by Haiku) or an explicit rename, nothing else. */
  const chatLabel = useCallback(
    (tab: ChatTab) => {
      if (!tab.sessionId) return "New session";
      const override = titleOverrides[tab.sessionId];
      if (override) return override;
      for (const group of sessionGroups) {
        const match = group.sessions.find((session) => session.id === tab.sessionId);
        if (match?.title) return match.title;
      }
      // A terminal tab has its id from the moment it is minted, so an id is not
      // evidence of a session: until `claude` has written the transcript there
      // is nothing to name the tab after, and a uuid is not a name.
      if (tab.surface === "terminal" && !tab.resumeFile) return "New session";
      return tab.sessionId.slice(0, 8);
    },
    [sessionGroups, titleOverrides],
  );

  /**
   * A fresh session tab, on whichever surface the setting names.
   *
   * One place, because there are three: the new-session action, the per-repo
   * seed, and the replacement made when a repo's last session is closed. All
   * three used to inline the same literal, and a fourth field is exactly the
   * kind of thing that gets added to two of them.
   *
   * A terminal tab is minted with its id already set. `claude` in a pty reports
   * nothing back, so the alternative is a tab that never learns which session it
   * is holding — no label, no rename, no resume, no row in the rail to match. The
   * id is handed to `--session-id` and the CLI writes its transcript under it.
   */
  const newSessionTab = useCallback((cwd: string): ChatTab => {
    // The ref, not the state: this callback is a dep of the per-repo seed and of
    // `forceCloseTab`, and both of those effects read as \"a repo changed\". Closing
    // over the state would make a flick of the setting a repo change too — the
    // seed would re-run, pull focus out of whatever file tab was in front, warm a
    // cold pane, and in a repo with no session left mint one nobody asked for.
    const surface = surfaceRef.current;
    return {
      kind: "chat",
      // Window-scoped: the counter restarts with each webview, and an id a
      // second window repeated would attach it to the first window's process
      // instead of spawning its own.
      id: `chat|${cwd}|${idScope()}new-${NEW_SESSION_LOAD}-${(newSessionCounter.current += 1)}`,
      cwd,
      sessionId: surface === "terminal" ? mintSessionId() : null,
      resumeFile: null,
      surface,
    };
  }, []);

  /** Focus the tab for this session, opening one if it is not already up. */
  const openSessionTab = useCallback((cwd: string, sessionId: string, file: string | null) => {
    setTabs((current) => {
      const existing = current.find(
        (tab) => tab.kind === "chat" && tab.sessionId === sessionId,
      );
      if (existing) {
        setActiveTab(existing.id);
        return current;
      }
      const tab: ChatTab = {
        kind: "chat",
        id: `chat|${cwd}|${sessionId}`,
        cwd,
        sessionId,
        resumeFile: file,
        // The surface is this app's choice, not the session's: a transcript is a
        // transcript, and `claude --resume` reads the ones the pane wrote as
        // readily as the pane reads the ones `claude` did.
        surface: surfaceRef.current,
      };
      setActiveTab(tab.id);
      return [...current, tab];
    });
  }, []);

  const openNewChatTab = useCallback(
    (cwd: string): string => {
      const tab = newSessionTab(cwd);
      setTabs((current) => [...current, tab]);
      setActiveTab(tab.id);
      return tab.id;
    },
    [newSessionTab],
  );

  /* ---------- side-by-side sessions and files ---------- */

  /** Two tabs sharing the centre pane. See `lib/sessionSplit`. */
  const [sessionSplit, setSessionSplit] = useState<SessionSplit | null>(null);
  /**
   * What the pair could hold of a tab the strip is showing: a session or a
   * file. Views (history, diffs, changes, the dashboard) take the whole pane.
   */
  const splitKindOf = useCallback<SplitKindOf>(
    (id) => {
      const tab = tabs.find((candidate) => candidate.id === id);
      if (!tab || !tabInRepo(tab, activeRepo)) return null;
      return tab.kind === "chat" || tab.kind === "file" ? tab.kind : null;
    },
    [tabs, activeRepo],
  );
  const splittable = useCallback((id: string) => splitKindOf(id) !== null, [splitKindOf]);
  const isSessionTab = useCallback((id: string) => splitKindOf(id) === "chat", [splitKindOf]);
  const splitOnScreen = splitShown(sessionSplit, activeTab, splittable);
  /**
   * Mirror of the pair on screen, for the retirement sweep: both of its tabs
   * are in front of you, and only one of them is `activeTab`.
   */
  const pairLeft = splitOnScreen ? sessionSplit.left : null;
  const pairRight = splitOnScreen ? sessionSplit.right : null;
  const onScreenRef = useRef<readonly string[]>([]);
  useEffect(() => {
    onScreenRef.current = pairLeft !== null && pairRight !== null ? [pairLeft, pairRight] : [];
  }, [pairLeft, pairRight]);
  /** Every tab in front of you, and the moment one stops being. */
  const lastShownRef = useRef<readonly string[]>([]);
  useEffect(() => {
    const shown = pairLeft !== null && pairRight !== null ? [pairLeft, pairRight] : [activeTab];
    const left = lastShownRef.current.filter((id) => !shown.includes(id));
    const now = Date.now();
    for (const id of left) leftAtRef.current.set(id, now);
    // By session as well, and stored: what was said while you were looking has
    // been seen, which the sweep has to know after a relaunch too.
    noteShown(
      tabsRef.current.flatMap((tab) =>
        tab.kind === "chat" && tab.sessionId !== null && left.includes(tab.id) ? [tab.sessionId] : [],
      ),
      now,
    );
    lastShownRef.current = shown;
  }, [activeTab, pairLeft, pairRight]);

  // A tab closed out from under the pair takes the pair with it.
  useEffect(() => {
    setSessionSplit((current) =>
      pruneSplit(current, (id) => tabs.some((tab) => tab.id === id)),
    );
  }, [tabs]);

  // Every way of putting a session in front (the strip, the rail, quick-open,
  // a close landing on its successor) goes through `activeTab`, so the swap
  // into the pair is done here rather than at each of them.
  const previousActiveRef = useRef(activeTab);
  useEffect(() => {
    const from = previousActiveRef.current;
    previousActiveRef.current = activeTab;
    if (from === activeTab) return;
    setSessionSplit((current) => followActive(current, from, activeTab, splitKindOf));
  }, [activeTab, splitKindOf]);

  /**
   * A tab's "Open to the Side": a file beside the session most recently in
   * front, a session beside whichever session or file was in front before it.
   *
   * Read from the history rather than `activeTab`, because the right-click that
   * opened the menu (or the drag that dropped it) may already have put this tab
   * in front.
   */
  const openToSide = useCallback(
    (tabId: string) => {
      const kind = splitKindOf(tabId);
      if (kind === null) return;
      const canPartner = kind === "file" ? isSessionTab : splittable;
      const front = tabHistoryRef.current.find((id) => id !== tabId && canPartner(id));
      if (!front) return;
      setSessionSplit(pairBeside(front, tabId, splitKindOf));
      setActiveTab(tabId);
    },
    [splitKindOf, splittable, isSessionTab],
  );

  /**
   * Put a session beside the one in front: `other` when named, else the one
   * most recently in front before it, else a new session. With a file in
   * front, the file goes beside the last session instead.
   */
  const splitSessionRight = useCallback(
    (other?: string) => {
      const front = activeTab;
      if (!activeRepo) return;
      if (other === undefined && splitKindOf(front) === "file") {
        openToSide(front);
        return;
      }
      if (!isSessionTab(front)) return;
      const partner =
        other ??
        tabHistoryRef.current.find((id) => id !== front && isSessionTab(id) && !inSplit(sessionSplit, id));
      // `openNewChatTab` moves focus to the new tab, and the pair has to be in
      // place before that move is followed, or it would be read as a swap.
      const right = partner && partner !== front ? partner : null;
      if (right) {
        setSessionSplit(makeSplit(front, right));
        setActiveTab(right);
        return;
      }
      const fresh = newSessionTab(activeRepo);
      setTabs((current) => [...current, fresh]);
      setSessionSplit(makeSplit(front, fresh.id));
      setActiveTab(fresh.id);
    },
    [activeTab, activeRepo, splitKindOf, isSessionTab, openToSide, sessionSplit, newSessionTab],
  );

  const unsplitSessions = useCallback(() => setSessionSplit(null), []);

  /** Which side of the pair on screen a tab is, or null when it is not in it. */
  const splitSide = (id: string): "left" | "right" | null =>
    !splitOnScreen ? null : id === sessionSplit.left ? "left" : id === sessionSplit.right ? "right" : null;

  /**
   * Drop targets for "Open to the Side" by dragging: the centre pane takes any
   * session or file, the session row only files (sessions dropped there are
   * reordering, which the tabs themselves handle).
   */
  const sideDropTarget = (accepts: "any" | "file") => {
    const accepted = () => {
      const dragging = dragTabRef.current;
      if (!dragging || inSplit(splitOnScreen ? sessionSplit : null, dragging)) return null;
      const kind = splitKindOf(dragging);
      return kind !== null && (accepts === "any" || kind === accepts) ? dragging : null;
    };
    return {
      onDragOver: (event: React.DragEvent<HTMLDivElement>) => {
        if (!accepted()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setSideDrop(true);
      },
      onDragLeave: (event: React.DragEvent<HTMLDivElement>) => {
        // Leaving for a child is not leaving.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setSideDrop(false);
      },
      onDrop: (event: React.DragEvent<HTMLDivElement>) => {
        const dragging = accepted();
        if (!dragging) return;
        event.preventDefault();
        openToSide(dragging);
        endDrag();
      },
    };
  };

  /** The box a side of the pair sits in; `null` is a tab with the pane to itself. */
  const splitSlotStyle = (side: "left" | "right" | null): React.CSSProperties => ({
    flex: side
      ? `${side === "left" ? sessionSplit!.share : 1 - sessionSplit!.share} 1 0`
      : 1,
    order: side === "right" ? 2 : 0,
    minWidth: 0,
    minHeight: 0,
  });

  const centerContentRef = useRef<HTMLDivElement>(null);
  const dragSessionSplit = useCallback((delta: number) => {
    const width = centerContentRef.current?.clientWidth ?? 0;
    if (width <= 0) return;
    setSessionSplit((current) => current && resizeSplitShare(current, delta / width));
  }, []);

  // Every repo needs at least one chat tab, or switching to it shows nothing.
  useEffect(() => {
    if (!activeRepo) return;
    setTabs((current) => {
      const hasChat = current.some((tab) => tab.kind === "chat" && tab.cwd === activeRepo);
      const next = hasChat ? current : [...current, newSessionTab(activeRepo)];
      // A tab from the repo being left is not shown any more, so holding focus
      // on one would blank the centre pane. Anything this repo's strip does
      // show keeps it: the dashboard, which switches repos when you click a
      // row, and a file restored at launch, with a fresh chat minted beside it
      // when the repo has none.
      setActiveTab((active) => pickFrontTab(next, active, tabHistoryRef.current, activeRepo));
      return next;
    });
  }, [activeRepo, newSessionTab]);

  /**
   * Open a file under `cwd`, which is the repo whose strip will show the tab.
   *
   * The id stays keyed by path alone, so one file is one editor however many
   * repos reach it — two buffers over one path would mean two undo stacks and
   * two savers racing the same mtime guard. The consequence is that reopening a
   * file from a second repo *moves* the tab rather than cloning it: the cwd is
   * rewritten so the tab is visible where it was just asked for, which beats
   * focusing a tab the strip in front does not show.
   */
  const openFile = useCallback((path: string, cwd: string) => {
    setSelectedFile(path);
    const id = `file:${path}`;
    setTabs((current) => {
      const existing = current.find((tab) => tab.id === id);
      if (existing) {
        return existing.kind === "file" && existing.cwd !== cwd
          ? current.map((tab) => (tab.id === id ? { ...tab, cwd } : tab))
          : current;
      }
      return [
        ...current,
        { id, kind: "file", label: path.split("/").pop() ?? path, path, cwd },
      ];
    });
    setActiveTab(id);
  }, []);

  /**
   * Mirror of `dirtyFiles` for `closeTab`, which must see the current value
   * without being rebuilt — and so re-memoising every tab — on each keystroke.
   */
  const dirtyFilesRef = useRef(dirtyFiles);
  useEffect(() => {
    dirtyFilesRef.current = dirtyFiles;
  }, [dirtyFiles]);

  /** Stable, so the editor's reporting effect does not re-run per render. */
  const handleFileDirty = useCallback((path: string, dirty: boolean) => {
    setDirtyFiles((current) =>
      (current[path] ?? false) === dirty ? current : { ...current, [path]: dirty },
    );
  }, []);

  /**
   * Save functions published by the mounted editors, so the close guard can
   * offer to flush a buffer instead of only offering to drop it.
   */
  const fileSaversRef = useRef(new Map<string, () => Promise<boolean>>());
  const registerFileSave = useCallback(
    (path: string, save: (() => Promise<boolean>) | null) => {
      if (save) fileSaversRef.current.set(path, save);
      else fileSaversRef.current.delete(path);
    },
    [],
  );

  /** The prompt being written in the sidebar: no tab holds it, but the window does. */
  const handlePromptDirty = useCallback(
    (dirty: boolean) => handleFileDirty(PROMPT_DRAFT, dirty),
    [handleFileDirty],
  );
  const registerPromptSave = useCallback(
    (save: (() => boolean) | null) => registerFileSave(PROMPT_DRAFT, save && (async () => save())),
    [registerFileSave],
  );

  /**
   * The same, for Format Document: the buffer lives in the editor pane, so the
   * menu row and the chord both have to reach in rather than hold the text.
   */
  const fileFormattersRef = useRef(new Map<string, () => Promise<boolean>>());
  const registerFileFormat = useCallback(
    (path: string, format: (() => Promise<boolean>) | null) => {
      if (format) fileFormattersRef.current.set(path, format);
      else fileFormattersRef.current.delete(path);
    },
    [],
  );

  /** Focus the dashboard, opening it if this window has not yet. */
  const openDashboard = useCallback(() => {
    setTabs((current) =>
      current.some((tab) => tab.id === DASHBOARD_TAB)
        ? current
        : [...current, { id: DASHBOARD_TAB, kind: "dashboard", label: "Dashboard" }],
    );
    setActiveTab(DASHBOARD_TAB);
  }, []);

  /**
   * Focus this repo's history tab, opening it if it has none.
   *
   * One per repo, keyed the way `restoreTab` keys it: opening history twice
   * from two places is the same tab, not a second copy of a `git log`.
   */
  const openHistory = useCallback((cwd: string) => {
    if (cwd === "") return;
    const id = `history|${cwd}`;
    setTabs((current) =>
      current.some((tab) => tab.id === id)
        ? current
        : [...current, { id, kind: "history", label: "History", cwd }],
    );
    setActiveTab(id);
  }, []);

  /**
   * Open what a pull just brought in.
   *
   * A pull is the one moment the repo changes under you without your having
   * written any of it, and "Fast-forward, 17 files changed" is not an answer to
   * what happened. This opens the range as its own history tab: the same graph,
   * the same messages, the same per-file patches, over the commits HEAD moved
   * across and nothing else.
   *
   * Keyed by the range, so pulling twice leaves two reviews rather than one
   * that quietly replaced the other, and a pull that brought nothing opens
   * nothing at all.
   */
  const openPullReview = useCallback((cwd: string, outcome: PullOutcome) => {
    const { before, after, commits } = outcome;
    if (cwd === "" || before === null || after === null || commits.length === 0) return;
    const id = `history|${cwd}|${before}..${after}`;
    setTabs((current) =>
      current.some((tab) => tab.id === id)
        ? current
        : [
            ...current,
            {
              id,
              kind: "history",
              label: `Pulled ${commits.length}`,
              cwd,
              range: { from: before, to: after },
            },
          ],
    );
    setActiveTab(id);
  }, []);

  /** Stable, so the memoised GitPane is not re-rendered by every Workbench render. */
  const pulledHere = useCallback(
    (outcome: PullOutcome) => openPullReview(activeRepo, outcome),
    [activeRepo, openPullReview],
  );

  /**
   * Watch what one session is doing to the code.
   *
   * One tab per session rather than per repo: two sessions in one repo are two
   * different answers, and the case this exists for is watching one of them
   * while the other runs. Re-opening focuses the tab that is already there, so
   * the rail's menu and the chat's button cannot mint two.
   */
  const openChanges = useCallback((session: SessionMeta) => {
    // Filed under the repo root, not the raw cwd: a session started in a
    // subdirectory would otherwise own a tab no strip ever shows.
    const cwd = session.cwd ? (knownRepoRoot(session.cwd) ?? session.cwd) : "";
    if (cwd === "" || session.file === "") return;
    const id = `changes|${cwd}|${session.id}`;
    setTabs((current) =>
      current.some((tab) => tab.id === id)
        ? current
        : [
            ...current,
            {
              id,
              kind: "changes",
              label: changesTabLabel(session.id),
              cwd,
              file: session.file,
              sessionId: session.id,
            },
          ],
    );
    setActiveTab(id);
  }, []);

  /**
   * A diff for `cwd`. The repo is in the id, not just the tab: a diff is titled
   * by a repo-relative path or a short sha, so `src/App.tsx` in two repos would
   * otherwise be one tab whose patch is whichever repo asked last.
   */
  const showDiff = useCallback((title: string, patch: string, cwd: string) => {
    const id = `diff|${cwd}|${title}`;
    setTabs((current) => {
      const existing = current.findIndex((tab) => tab.id === id);
      const tab: Tab = { id, kind: "diff", label: title.slice(0, 40), patch, cwd };
      if (existing === -1) return [...current, tab];
      const next = [...current];
      next[existing] = tab;
      return next;
    });
    setActiveTab(id);
  }, []);

  /**
   * `openFile` and `showDiff` bound to the repo in front.
   *
   * Every caller — the tree, the git pane, a path clicked in the chat — belongs
   * to the active repo already: the strip only shows that repo's chats, so the
   * only clickable pane is one of its own. Binding here rather than widening
   * three prop signatures keeps the panes ignorant of which repo owns a tab, and
   * memoising on `activeRepo` means a repo switch is the only thing that
   * re-renders the memoised ones.
   */
  const openFileHere = useCallback(
    // A relative path is the repo's: inline code in a README preview names
    // files that way. Panes with a better base (a chat's cwd) resolve first.
    (path: string) => openFile(resolvePath(activeRepo, path, home), activeRepo),
    [openFile, activeRepo, home],
  );
  /** The editor has made its jump. Kept, it would be made again on every reopen. */
  const handleRevealed = useCallback(
    (nonce: number) => setReveal((current) => consumeReveal(current, nonce)),
    [],
  );
  /** Open a file and land on the match the search pane was showing. */
  const openMatch = useCallback(
    (path: string, target: MatchTarget) => {
      openFileHere(path);
      setReveal({ ...target, path, nonce: (revealCounter.current += 1) });
    },
    [openFileHere],
  );
  /** A path clicked in a chat: the file, on the line the link named if it named one. */
  const openFileAt = useCallback(
    (path: string, line: number | null, column: number | null) => {
      if (line === null) {
        openFileHere(path);
        return;
      }
      const at = column ?? 1;
      openMatch(path, { line, column: at, endColumn: at, text: null });
    },
    [openFileHere, openMatch],
  );
  /**
   * A folder clicked in a chat: its row in the Explorer, opened and scrolled to.
   *
   * Only the active repo's tree can show it; a folder outside goes to the
   * system file manager, which is where the copy-paste used to end up anyway.
   */
  const [treeReveal, setTreeReveal] = useState<{ path: string; nonce: number } | null>(null);
  const revealDirHere = useCallback(
    (path: string) => {
      if (!activeRepo || !isUnder(path, activeRepo)) {
        void revealPath(path);
        return;
      }
      setLeftCollapsed(false);
      setSidebarView("explorer");
      setTreeReveal((current) => ({ path, nonce: (current?.nonce ?? 0) + 1 }));
    },
    [activeRepo],
  );
  const showDiffHere = useCallback(
    (title: string, patch: string) => showDiff(title, patch, activeRepo),
    [showDiff, activeRepo],
  );

  /* ---------- tab reordering ---------- */

  /**
   * Dragged tab id.
   *
   * State, not a ref: the dragged tab dims while it moves, and a ref write
   * would not paint that until some unrelated render happened to come along. It
   * changes twice per drag — on start and on end — so the renders are free.
   */
  const [dragTab, setDragTab] = useState<string | null>(null);
  /** Read inside the drag handlers, which must see the id set moments earlier. */
  const dragTabRef = useRef<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; side: "before" | "after" } | null>(
    null,
  );

  /** Move `fromId` to sit before or after `toId`. Keyed by id, not index: the
   *  splice that removes the dragged tab shifts every index after it. */
  const moveTab = useCallback(
    (fromId: string, toId: string, side: "before" | "after") => {
      if (fromId === toId) return;
      setTabs((current) => {
        const from = current.findIndex((tab) => tab.id === fromId);
        if (from === -1) return current;
        const next = [...current];
        const [moved] = next.splice(from, 1);
        const to = next.findIndex((tab) => tab.id === toId);
        if (to === -1) return current;
        next.splice(side === "before" ? to : to + 1, 0, moved);
        return next;
      });
    },
    [],
  );

  /** Which half of the tab the pointer is over, so a drop lands where it looks. */
  const dropSide = (event: React.DragEvent<HTMLDivElement>): "before" | "after" => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientX < box.left + box.width / 2 ? "before" : "after";
  };

  /**
   * A tab dragged to the centre pane's right half, or a file dragged onto the
   * session row, is about to open to the side. The flag paints the preview.
   */
  const [sideDrop, setSideDrop] = useState(false);

  const endDrag = useCallback(() => {
    dragTabRef.current = null;
    setDragTab(null);
    setDropHint(null);
    setSideDrop(false);
  }, []);

  /** Close without asking. Everything the close guard below decides to allow. */
  const forceCloseTab = useCallback(
    (id: string) => {
      statusHandlersRef.current.delete(id);
      sessionIdHandlersRef.current.delete(id);
      setTabStatus((current) => {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
      // Closing a chat is the one teardown that means "I am done with this" —
      // the pane's own unmount only detaches, because it also fires for tab and
      // repo switches. Without this the child outlives the tab, burning tokens
      // with nothing left to reach it. Outside the updater, which React may run
      // twice; the backend tolerates ids it does not know, so a dead chat is a
      // no-op either way.
      if (id.startsWith("chat|")) {
        void claudeKill(id).catch(() => {});
        // The pane's debug buffer keeps every frame it ever saw; the drawer's
        // clear button is the only other caller and it dies with the tab.
        clearDebug(id);
      }
      // Outside the updater, which React may run twice: dropping the id is
      // idempotent, but so is every other side effect that was moved out here.
      tabHistoryRef.current = tabHistoryRef.current.filter((seen) => seen !== id);
      handedAtRef.current.delete(id);
      leftAtRef.current.delete(id);
      draftTabsRef.current.delete(id);
      // A turn the pane never sent goes with it. Kept, it would be sent out of
      // nowhere the next time the session is opened, and a one-off run again
      // meanwhile would then go twice. The one-off itself is still listed.
      setDirectRequests((current) => {
        if (!(id in current)) return current;
        const { [id]: _, ...rest } = current;
        return rest;
      });
      const sent = new Set(sentAttempts(inFlightRef.current));
      for (const [attempt, handoff] of [...inFlightRef.current]) {
        if (handoff.pane !== id) continue;
        inFlightRef.current.delete(attempt);
        // Its row said it ran when it was handed over, and it did not go out.
        if (!sent.has(attempt)) {
          noteRun(promptOf(attempt), skipped(new Date(), "tab closed before it was sent"));
        }
      }
      setTabs((current) => {
        const next = current.filter((tab) => tab.id !== id);
        if (activeTabRef.current !== id) return next;
        // Only a tab the strip shows is selectable: a tab from another repo is
        // filtered out of it, so focusing one leaves the centre pane blank.
        const selectable = next.filter((tab) => tabInRepo(tab, activeRepo));
        // A file or dashboard tab is selectable but is not a chat: leaving the
        // repo with none of its own means no live session, so the seed runs
        // even when something else could hold focus. The seed effect only runs
        // on a repo change, so the replacement has to be made here.
        const fresh =
          activeRepo && !selectable.some((tab) => tab.kind === "chat")
            ? newSessionTab(activeRepo)
            : null;
        // The seeded tab has never been in front, so it cannot win the history
        // walk — it is only ever the fallback, which is what it is for.
        const successor = successorTab(
          fresh ? [...selectable, fresh] : selectable,
          tabHistoryRef.current,
        );
        setActiveTab(successor?.id ?? "");
        return fresh ? [...next, fresh] : next;
      });
    },
    [activeRepo, newSessionTab],
  );

  /**
   * File tab whose close is waiting on an answer about its unsaved edits.
   *
   * An in-app prompt rather than the dialog plugin's `ask`, which only has two
   * buttons: dropping edits, keeping them, and keeping the tab open are three
   * different answers, and collapsing any two of them loses work.
   */
  const [closePrompt, setClosePrompt] = useState<{ id: string; path: string } | null>(null);

  /** Close a tab, stopping first when that would silently drop unsaved edits. */
  const closeTab = useCallback(
    (id: string) => {
      const path = id.startsWith("file:") ? id.slice("file:".length) : null;
      if (path !== null && dirtyFilesRef.current[path]) {
        setClosePrompt({ id, path });
        return;
      }
      forceCloseTab(id);
    },
    [forceCloseTab],
  );

  /** "Save and close": the tab only goes if the write actually landed. */
  const saveAndCloseTab = useCallback(
    async (id: string, path: string) => {
      const save = fileSaversRef.current.get(path);
      setClosePrompt(null);
      // A save that failed — a conflict, a read-only file — leaves the tab up
      // with its editor showing why, and in front, since it need not have been.
      // Closing anyway would hide the reason.
      if (save && !(await save().catch(() => false))) {
        setActiveTab(id);
        return;
      }
      forceCloseTab(id);
    },
    [forceCloseTab],
  );

  /**
   * Files the window was asked to close over with unsaved edits in them, while
   * the prompt about them is up.
   */
  const [exitPrompt, setExitPrompt] = useState<string[] | null>(null);
  const exitPromptRef = useRef<HTMLDivElement>(null);

  /** Whether the window has to stay open for an answer about unsaved files. */
  const holdClose = useCallback((): boolean => {
    const decision = closeDecision(dirtyFilesRef.current);
    if (decision.close) return false;
    // Drawn before this returns, so that what holds the window is a prompt on
    // screen and not the intention to show one: if it could not be drawn there
    // would be nothing to answer, and no way out of the window.
    flushSync(() => setExitPrompt(decision.files));
    if (exitPromptRef.current === null) return false;
    // Rust takes a window out of the schedule and control election on the close
    // request itself. This one is staying, so it goes back in.
    void claimControl().catch(() => {});
    return true;
  }, []);

  // File ▸ Exit and the window's own button both arrive as a close request.
  const anyDirty = useMemo(() => !closeDecision(dirtyFiles).close, [dirtyFiles]);
  const guarded = anyDirty || CLOSE_GUARD_LEFT_OVER;
  useEffect(() => (guarded ? guardClose(holdClose) : undefined), [guarded, holdClose]);

  /** "Save all and exit": the window only goes if every write landed. */
  const saveAllAndExit = useCallback(async (files: string[]) => {
    setExitPrompt(null);
    const left = await saveAll(files, (path) => fileSaversRef.current.get(path));
    if (left.length === 0) {
      await forceCloseWindow();
      return;
    }
    // The first editor that refused is brought forward: it says why.
    if (left[0] === PROMPT_DRAFT) {
      setSidebarView("prompts");
      setLeftCollapsed(false);
    }
    const tab = tabsRef.current.find((open) => open.id === `file:${left[0]}`);
    if (tab?.kind === "file") setActiveRepo(tab.cwd);
    if (tab) setActiveTab(tab.id);
    setSystemMessage(`Not closed: ${left.length === 1 ? unsavedName(left[0]) : `${left.length} edits`} could not be saved.`);
  }, []);

  /**
   * Follow a renamed or moved path with whatever is open over it.
   *
   * A file tab's id *is* its path (`file:/repo/a.ts`), so a rename has to
   * rewrite the id as well as the label, and everything else keyed by id — the
   * active tab, the recently-visited stack — has to be rewritten with it.
   * Leaving the tab pointed at the old path would give the editor a buffer it
   * can read but never save.
   *
   * Only clean buffers get here: the tree refuses to move a path with unsaved
   * edits under it, which is why the saver map can simply be re-keyed.
   */
  const handlePathRenamed = useCallback((from: string, to: string) => {
    const moved = (path: string) => repointPath(path, from, to);
    setTabs((current) =>
      current.map((tab) => {
        if (tab.kind !== "file") return tab;
        const path = moved(tab.path);
        return path === null
          ? tab
          : { ...tab, id: `file:${path}`, path, label: baseName(path) };
      }),
    );
    setActiveTab((current) => {
      if (!current.startsWith("file:")) return current;
      const path = moved(current.slice("file:".length));
      return path === null ? current : `file:${path}`;
    });
    tabHistoryRef.current = tabHistoryRef.current.map((id) => {
      if (!id.startsWith("file:")) return id;
      const path = moved(id.slice("file:".length));
      return path === null ? id : `file:${path}`;
    });
    setSelectedFile((current) => (current === null ? current : moved(current) ?? current));
    // Nothing to do for the saver and formatter maps: `FileView` registers and
    // deregisters itself against the path it was given, and its cleanup runs
    // with the old path in hand — see the effects keyed on `path` in Viewer.
  }, []);

  /*
   * What a rename costs the editor, and why it is left as is.
   *
   * A file tab's key is its id, and its id follows its path, so a rename
   * remounts the editor. The buffer is safe — the tree refuses to rename a path
   * with unsaved edits under it — but the native undo stack, the caret and the
   * scroll position all reset, as if the file had been closed and reopened.
   * Keeping them would mean teaching `FileView` that a path change can be the
   * same file under a new name, and that is the one component where a
   * speculative change risks the stale-write guard the whole editor is built
   * around. Reopening a just-renamed file is the cheap workaround.
   */

  /** Close what was open over a deleted path, and anything under it. */
  const handlePathDeleted = useCallback(
    (path: string) => {
      for (const tab of closingOrder(tabsRef.current, activeTabRef.current)) {
        if (tab.kind === "file" && isUnder(tab.path, path)) forceCloseTab(tab.id);
      }
      setSelectedFile((current) => (current && isUnder(current, path) ? null : current));
    },
    [forceCloseTab],
  );

  /**
   * Whether a path, or anything under it, has edits the tree would destroy.
   *
   * Reads the ref and not the state so the callback stays stable: taking
   * `dirtyFiles` as a dependency would re-render the whole explorer on every
   * keystroke in the editor.
   */
  const hasUnsavedEdits = useCallback(
    (path: string) =>
      Object.entries(dirtyFilesRef.current).some(([file, dirty]) => dirty && isUnder(file, path)),
    [],
  );

  /**
   * Close chat tabs whose session has been quiet for two days, or been archived.
   *
   * Riding on `sessionGroups` rather than a timer of its own, because that is
   * already the sweep: the sessions pane rescans every 15 seconds and on every
   * `sessions://changed`, and the scan is where the watermarks come from. (One
   * that found nothing new gets here only every half minute or so.) So
   * this runs once shortly after launch, when the strip a restored window puts
   * up is at its most stale, and then keeps running — a window left open for a
   * day would otherwise re-accumulate exactly what the launch sweep cleared.
   *
   * The two predicates are dependencies in their own right, and are the reason
   * this does not depend on `flags` whole: both are memoised on their own map,
   * so archiving a session sweeps on that commit instead of waiting for the
   * next scan, while the read/unread marks — which churn as you
   * click through the rail — do not re-arm anything. The sweep does read them,
   * through a ref, so a session marked read goes on the next scan.
   *
   * `forceCloseTab` and not `closeTab`: the guard `closeTab` adds is the unsaved
   * -buffer prompt, which only file tabs can trigger and `retirableTabs` never
   * returns one. Going through it would only add a branch that cannot be taken.
   */
  const flagsRef = useRef(flags);
  flagsRef.current = flags;
  useEffect(() => {
    const shown = readShown();
    const stale = retirableTabs({
      tabs: tabsRef.current,
      sessions: sessionsById(sessionGroups),
      activeTab: activeTabRef.current,
      onScreen: onScreenRef.current,
      isPinned: flags.isPinned,
      isArchived: flags.isArchived,
      isSeen: (session) =>
        hasBeenSeen({
          lastActivityMs: session.lastActivityMs,
          reviewed: flagsRef.current.isReviewed(session),
          markedUnread: flagsRef.current.isMarkedUnread(session.id),
          seenAt: flagsRef.current.seenAt(session.id),
          shownAt: shown[session.id],
        }),
      handedAt: handedAtRef.current,
      leftAt: leftAtRef.current,
      hasDraft: (tabId) => draftTabsRef.current.has(tabId),
      now: Date.now(),
    });
    for (const id of stale) forceCloseTab(id);
  }, [sessionGroups, flags.isPinned, flags.isArchived, forceCloseTab]);

  /* ---------- session switching ---------- */

  /**
   * Where the chat pane for a session should open.
   *
   * App-level rather than a tab field because opening a session is idempotent:
   * `openSessionTab` focuses a session already up instead of adding a second
   * tab, so a request carried in the tab record would be ignored for exactly
   * the sessions you are most likely to jump around inside. As a prop it
   * reaches the mounted pane either way, and the token makes the same request
   * twice into two requests.
   */
  const [chatAnchor, setChatAnchor] = useState<ChatAnchor | null>(null);
  const anchorTokenRef = useRef(0);

  const resumeSessionFromSidebar = useCallback(
    async (session: SessionMeta, anchor?: number) => {
      // A session belongs to the window that raised it. The rail lists every
      // session on disk, so a click here can land on one another window is
      // running — and opening it would attach a second pane to that process:
      // two composers on one stdin, and a kill the moment the other window
      // closes. Raise the window that owns it instead, which is where the
      // conversation already is. Asked of Rust on the click rather than read
      // from the polled map, so the answer is the live one.
      let owner: string | null = null;
      try {
        owner = await sessionOwner(session.id);
      } catch {
        // No answer is not a reason to refuse the click: fall through and open
        // it here, which is what this did before ownership existed.
      }
      if (owner && owner !== windowLabel()) {
        try {
          await focusWindow(owner);
          return;
        } catch {
          // The window went away between the two calls; its chat died with it,
          // so opening the session here is now the right thing.
        }
      }
      // A session belongs to the directory it was started in; follow it there so
      // the file tree and git panes stay in sync with the chat.
      const cwd = session.cwd ? await repoRoot(session.cwd) : activeRepo;
      setActiveRepo(cwd);
      // Where in the transcript to open, published before the tab so a pane
      // that mounts for this click already has it. Set on every open, not only
      // an anchored one: opening a session plainly means "show me the session",
      // which is how a pane parked on an old search hit gets back to the end.
      setChatAnchor({
        sessionId: session.id,
        offset: anchor ?? null,
        token: (anchorTokenRef.current += 1),
      });
      // Opening is idempotent: a session already up is focused, not respawned,
      // so two processes can never append to one transcript.
      openSessionTab(cwd, session.id, session.file);
    },
    [activeRepo, openSessionTab],
  );

  const startNewSession = useCallback(
    async (cwd: string) => {
      const root = await repoRoot(cwd);
      setActiveRepo(root);
      openNewChatTab(root);
    },
    [openNewChatTab],
  );

  /**
   * Pick a thread back up: a new session in the repo its newest session ran in,
   * with the thread's note and history waiting in the composer. Always the chat
   * surface, because a pty has no composer to put the primer in — and never
   * sent on its own: you read it, trim it, then send it.
   */
  const continueThread = useCallback(
    async (thread: Thread, metaById: Map<string, SessionMeta>) => {
      const cwd = continueCwd(thread, activeRepo);
      if (!cwd) {
        setSystemMessage(`No repo to continue “${thread.title}” in. Open one first.`);
        return;
      }
      const root = await repoRoot(cwd);
      setActiveRepo(root);
      const tab: ChatTab = {
        ...newSessionTab(root),
        sessionId: null,
        surface: "chat",
        draft: continuePrimer(thread, metaById),
      };
      threadForTabRef.current.set(tab.id, { threadId: thread.id, cwd: root });
      setTabs((current) => [...current, tab]);
      setActiveTab(tab.id);
    },
    [activeRepo, newSessionTab],
  );

  // Switching repos from the picker also detaches the chat from its old session.
  const selectRepo = useCallback(
    (path: string) => {
      // The sidebar passes a session's raw cwd and quick-open passes a repo root,
      // so both are normalised before comparing — a bare string compare misses
      // the sidebar path and tears down the chat you are currently using.
      //
      // Synchronous whenever the root is already known, which is every
      // discovered repo and every scanned project: awaiting a `rev-parse` here
      // put an IPC hop and a child process between the click and the switch,
      // and the whole workbench sat on the old repo until it answered. An
      // unknown path — a directory just opened from the file dialog — still
      // waits, once, and is remembered.
      const known = knownRepoRoot(path);
      if (known !== null) {
        // Tabs are per repo and stay mounted, so switching repos no longer tears
        // down a chat: the effect below just brings that repo's tabs forward.
        if (known !== activeRepo) setActiveRepo(known);
        return;
      }
      void repoRoot(path).then((root) => {
        if (root !== activeRepo) setActiveRepo(root);
      });
    },
    [activeRepo],
  );

  /* ---------- keyboard ---------- */

  // The attached session's title lives in the scan, not in the chat stream.
  //
  // Authoritative on every exit, including the misses: bailing out early left
  // the previous session's title on the panel after switching to a session the
  // scan has not picked up yet, or to a fresh chat with no uuid at all.
  useEffect(() => {
    const match = liveSessionId
      ? sessionGroups.flatMap((group) => group.sessions).find((s) => s.id === liveSessionId)
      : undefined;
    setChatStats((current) => {
      const title = match?.title ?? null;
      // Seed the model from the scan so the panel is populated before the
      // first live turn; a real assistant frame overwrites it.
      const model = current.model ?? match?.model ?? null;
      if (current.title === title && current.model === model) return current;
      return { ...current, title, model };
    });
  }, [liveSessionId, sessionGroups]);

  /**
   * Back-fill `resumeFile` once the scan knows a fresh chat's transcript.
   *
   * A tab opened as "New session" has no path, so a remount of its pane had
   * nothing to rehydrate from. Panes no longer unmount on a repo switch, but a
   * restart or a future remount still needs the path to come back with history.
   */
  useEffect(() => {
    setTabs((current) => {
      let changed = false;
      const next = current.map((tab) => {
        if (tab.kind !== "chat" || !tab.sessionId || tab.resumeFile) return tab;
        const match = sessionGroups
          .flatMap((group) => group.sessions)
          .find((s) => s.id === tab.sessionId);
        if (!match) return tab;
        changed = true;
        return { ...tab, resumeFile: match.file };
      });
      return changed ? next : current;
    });
  }, [sessionGroups]);

  /* Void-returning wrappers with stable identities, so the memoized sidebar
     panes are not re-rendered by fresh inline arrows on every App render. */
  const handleSelectRepo = useCallback((path: string) => void selectRepo(path), [selectRepo]);
  const handleResume = useCallback(
    (session: SessionMeta, anchor?: number) => {
      markTabsRead(session.id);
      void resumeSessionFromSidebar(session, anchor);
    },
    [markTabsRead, resumeSessionFromSidebar],
  );
  const handleNewSession = useCallback(
    (cwd: string) => void startNewSession(cwd),
    [startNewSession],
  );
  const handleContinueThread = useCallback(
    (thread: Thread, metaById: Map<string, SessionMeta>) => void continueThread(thread, metaById),
    [continueThread],
  );

  const currentTab = tabs.find((tab) => tab.id === activeTab);

  // The file in front is the one the explorer marks, however it came forward:
  // a tab click, a close that uncovered it, a repo switch. `openFile` setting it
  // was only ever right for the moment of opening.
  const frontFile = currentTab?.kind === "file" ? currentTab.path : null;
  useEffect(() => {
    if (frontFile !== null) setSelectedFile(frontFile);
  }, [frontFile]);

  /** The chat tab in front, if the front tab is a chat at all. */
  const activeChat = currentTab?.kind === "chat" ? currentTab : null;
  /**
   * Whether a chat pane of ours is what is in front.
   *
   * The distinction the transport state depends on: `phase` and `chatStats` are
   * pushed by a ChatPane and by nothing else, so a front tab that is not one —
   * a session running in a pty, a file, the dashboard — has nobody to describe
   * it and nobody to correct what the last pane said.
   */
  const paneChat = activeChat?.surface === "chat" ? activeChat : null;

  /**
   * A saved prompt on its way to one tab's composer or pty.
   *
   * Addressed to a tab id, so switching tabs afterwards cannot redeliver it to
   * whichever pane comes forward next, and tokened so clicking the same prompt
   * twice pastes it twice.
   */
  const [pasteRequests, setPasteRequests] = useState<Record<string, PasteRequest>>({});
  const pasteTokenRef = useRef(0);
  /**
   * One slot per tab rather than one for the app: a scheduled run lands in a
   * background tab while you click a prompt into the one in front, and a
   * single slot would let the second request overwrite the first before its
   * pane had rendered it.
   */
  const deliverPrompt = useCallback((tabId: string, text: string, submit: boolean): Handoff => {
    pasteTokenRef.current += 1;
    const request = { token: pasteTokenRef.current, text, submit };
    handedAtRef.current.set(tabId, Date.now());
    setPasteRequests((current) => ({ ...current, [tabId]: request }));
    return { pane: tabId, channel: "paste", token: request.token };
  }, []);
  /**
   * Send a turn into a pane without going through its composer, warming the
   * pane first if it was restored and never shown: a cold pane spawns nothing,
   * so the turn would wait for a click that may never come.
   */
  const deliverDirect = useCallback((tabId: string, text: string): Handoff => {
    pasteTokenRef.current += 1;
    const request = { token: pasteTokenRef.current, text };
    handedAtRef.current.set(tabId, Date.now());
    setDirectRequests((current) => ({
      ...current,
      [tabId]: [...(current[tabId] ?? []), request].slice(-DIRECT_KEEP),
    }));
    setColdTabs((current) => {
      if (!current.has(tabId)) return current;
      const next = new Set(current);
      next.delete(tabId);
      return next;
    });
    return { pane: tabId, channel: "direct", token: request.token };
  }, []);
  /** Take back a turn its pane has not sent. The pane reads its list again before each. */
  const withdrawDirect = useCallback(({ pane, token }: Handoff) => {
    setDirectRequests((current) => {
      const queued = current[pane];
      if (!queued?.some((request) => request.token === token)) return current;
      return { ...current, [pane]: queued.filter((request) => request.token !== token) };
    });
  }, []);
  /** Mirror of the rail's scan, for lookups from timers and event handlers. */
  const sessionGroupsRef = useRef(sessionGroups);
  useEffect(() => {
    sessionGroupsRef.current = sessionGroups;
  }, [sessionGroups]);
  /**
   * A follow-up: a turn sent into an existing session rather than a new one.
   *
   * Lands in the tab already holding the session when there is one, and
   * otherwise reopens it in a tab behind whatever is in front. Either way it is
   * a turn of its own, so a half-typed message in that composer stays put.
   * Returns where it went, or why it could not. "Went" is handed to the pane:
   * the turn is sent once `claude` is up, which `handoff` is how to ask about.
   *
   * Not into a session another window is running. A tab here would be refused
   * its start (one owner per session), after this had already answered "sent":
   * the turn went nowhere, and a one-off was then deleted as done. Refused
   * instead, so the prompt stays listed and the line says which window has it.
   */
  const runInSession = useCallback(
    async (sessionId: string, text: string, project: string | null, focus: boolean) => {
      // No answer is not a reason to refuse: carry on as before ownership.
      const owner = await sessionOwner(sessionId).catch(() => null);
      if (owner && owner !== windowLabel()) {
        return { ok: false as const, error: `that session is open in ${windowName(owner)}` };
      }
      const open = tabsRef.current.find(
        (tab): tab is ChatTab => tab.kind === "chat" && tab.sessionId === sessionId,
      );
      if (open && open.surface !== "chat") {
        return { ok: false as const, error: "that session is open in a terminal tab, which mangouste cannot type into" };
      }
      const known = findSession(sessionGroupsRef.current, sessionId);
      const cwd = open?.cwd ?? known?.cwd ?? project;
      if (!cwd) return { ok: false as const, error: "mangouste does not know where that session lives" };
      // The id `openSessionTab` mints, so a later click in the rail finds
      // this tab rather than opening a second one onto the same session.
      const tab: ChatTab = open ?? {
        kind: "chat",
        id: `chat|${cwd}|${sessionId}`,
        cwd,
        sessionId,
        resumeFile: known?.file ?? null,
        surface: "chat",
      };
      if (!open) setTabs((current) => (current.some((t) => t.id === tab.id) ? current : [...current, tab]));
      const handoff = deliverDirect(tab.id, text);
      if (focus) {
        void repoRoot(cwd).then((root) => {
          setActiveRepo(root);
          setActiveTab(tab.id);
        });
      }
      return { ok: true as const, cwd, handoff };
    },
    [deliverDirect],
  );
  const runPrompt = useCallback(
    async (prompt: QuickPrompt) => {
      const deliver = (tabId: string, submit: boolean) => deliverPrompt(tabId, prompt.text, submit);
      if (prompt.session) {
        const ran = await runInSession(prompt.session, prompt.text, prompt.project, true);
        if (!ran.ok) setSystemMessage(`“${prompt.label}” not sent: ${ran.error}.`);
        else if (isTimed(prompt)) {
          noteRun(prompt.id, started(new Date(), ran.handoff.pane, prompt.session));
        }
        return;
      }
      if (activeChat && !prompt.newSession) {
        deliver(activeChat.id, prompt.submit);
        return;
      }
      const where = (prompt.newSession && prompt.project) || activeRepo;
      if (!where) {
        setSystemMessage("Open a repo first: a prompt needs a session to go to.");
        return;
      }
      const root = where === activeRepo ? where : await repoRoot(where);
      if (root !== activeRepo) setActiveRepo(root);
      // Always a chat pane, whatever the default surface: a pty would take the
      // paste at the shell prompt, before `claude` is up to read it.
      const tab: ChatTab = {
        ...newSessionTab(root),
        sessionId: null,
        surface: "chat",
        ...spawnModeOf(prompt.newSession ? promptSpawnMode(prompt, permissionMode) : undefined),
      };
      setTabs((current) => [...current, tab]);
      setActiveTab(tab.id);
      // A prompt that asked for a new session gets its "send" honoured once the
      // pane is up. One that only landed here because nothing was in front is
      // left as a draft: nobody chose to start a session with it.
      deliver(tab.id, prompt.newSession && prompt.submit);
      // Run by hand is run: its row must not go on saying it has not been today.
      if (isTimed(prompt)) noteRun(prompt.id, started(new Date(), tab.id, tab.sessionId));
    },
    [activeChat, activeRepo, newSessionTab, deliverPrompt, runInSession, permissionMode],
  );
  const handleRunPrompt = useCallback(
    (prompt: QuickPrompt) => {
      // Still listed until its pane sends it, and a click would send it twice.
      if (inFlightRef.current.has(attemptKey(prompt))) {
        setSystemMessage(
          `“${prompt.label}” is waiting in its session, and goes out once claude is running there.`,
        );
        return;
      }
      void runPrompt(prompt);
    },
    [runPrompt],
  );
  /** Recent repos first, then every other one, as the palette lists them. */
  const repoEntries = useMemo(() => buildEntries(sessionGroups, repos), [sessionGroups, repos]);
  const promptProjects = useMemo(
    () => repoEntries.map(({ path, label }) => ({ path, label })),
    [repoEntries],
  );
  const pasteRequestFor = (tabId: string): PasteRequest | null => pasteRequests[tabId] ?? null;

  /**
   * A scheduled prompt's run: a new chat that sends, opened behind whatever
   * you are doing. No tab switch and no repo switch, because a schedule firing
   * must not pull the workbench out from under a half-typed message; the run
   * shows up in the rail like any other session, and the status line says so.
   */
  /** What the run was handed to; null when it was skipped, and why is on the status line. */
  const runScheduled = useCallback(
    async (prompt: QuickPrompt): Promise<Handoff | null> => {
      const note = (run: RunEntry) => noteRun(prompt.id, run);
      const now = new Date();
      if (prompt.session) {
        const ran = await runInSession(prompt.session, prompt.text, prompt.project, false);
        setSystemMessage(
          ran.ok
            ? `Scheduled “${prompt.label}” sent to its session in ${repoLabel(ran.cwd)}.`
            : `Scheduled “${prompt.label}” skipped: ${ran.error}.`,
        );
        note(ran.ok ? started(now, ran.handoff.pane, prompt.session) : skipped(now, ran.error));
        return ran.ok ? ran.handoff : null;
      }
      const where = prompt.project ?? activeRepo;
      if (!where) {
        setSystemMessage(`Scheduled “${prompt.label}” skipped: no repo to run it in.`);
        note(skipped(now, "no repo to run it in"));
        return null;
      }
      const root = await repoRoot(where);
      const tab: ChatTab = {
        ...newSessionTab(root),
        sessionId: null,
        surface: "chat",
        ...spawnModeOf(promptSpawnMode(prompt, permissionMode)),
      };
      setTabs((current) => [...current, tab]);
      // Not through the composer. What lands there counts as delivered while
      // `claude` is still starting, and a start that failed, a tab closed or a
      // key typed in it meanwhile lost a prompt already off the list.
      const handoff = deliverDirect(tab.id, prompt.text.trim());
      setSystemMessage(`Scheduled “${prompt.label}” started in ${repoLabel(root)}.`);
      note(started(now, tab.id, tab.sessionId));
      return handoff;
    },
    [activeRepo, newSessionTab, deliverDirect, runInSession, permissionMode],
  );
  /** The session a scheduled run went to, from its row in the sidebar. */
  const openRunSession = useCallback(
    (sessionId: string) => {
      const meta = sessionGroupsRef.current
        .flatMap((group) => group.sessions)
        .find((session) => session.id === sessionId);
      if (meta) handleResume(meta);
      else setSystemMessage("That run's session is not in the Sessions list: archived, deleted, or not scanned yet.");
    },
    [handleResume],
  );
  const runScheduledRef = useRef(runScheduled);
  useEffect(() => {
    runScheduledRef.current = runScheduled;
  });
  /**
   * The schedule clock. One window only, the one `isControlWindow` names
   * (`main` while it is open): the prompt list is shared by every
   * window, and two windows each firing a run would be two sessions doing the
   * same job. Reads the list from the store on each tick, so an edit in any
   * window is picked up without a message between them.
   *
   * No catch-up for cron: a run whose minute passed while the app was closed
   * or the machine asleep is skipped, not replayed late, the way cron itself
   * does. A one-off is the exception: it runs late rather than never, and is
   * removed from the list once its pane has sent it. One that could not run
   * (its session is in a terminal tab, its repo unknown, `claude` never came
   * up) stays listed as "due now" and is tried again at the next launch, not on
   * every tick, unless it is edited first: see `wasTried`. One whose editor
   * is open with unsaved changes waits for the edit.
   *
   * A paused prompt never runs, and its missed minutes are gone like any other.
   * A one-off resumed after its time is simply late, so it runs on the next tick.
   */
  const triedRef = useRef<Tried>(new Map());
  /** Attempts being handed over right now, before there is a hand-off to record. */
  const startingRef = useRef(new Set<string>());
  useEffect(() => {
    // Every window keeps the timer and asks on each tick, because the role
    // moves: close `main` with a second window open and that one takes over.
    let warned = false;
    let sentTimer: number | null = null;
    // Runs only while something is in flight, and takes a one-off off the list
    // when its pane has sent it. One changed before that is taken back from the
    // pane instead, and is due again as it now stands.
    const settleSent = () => {
      sentTimer = null;
      const sent = sentAttempts(inFlightRef.current);
      if (sent.length > 0) {
        writePrompts(withoutAttempts(readPrompts(), sent));
        for (const attempt of sent) inFlightRef.current.delete(attempt);
      }
      for (const attempt of staleAttempts(inFlightRef.current, readPrompts(), heldPrompt())) {
        const waiting = inFlightRef.current.get(attempt);
        inFlightRef.current.delete(attempt);
        triedRef.current = withoutTried(triedRef.current, [attempt]);
        if (!waiting) continue;
        withdrawDirect(waiting);
        // Its row said it ran when it was handed over, and it did not go out.
        noteRun(promptOf(attempt), skipped(new Date(), "changed before it was sent"));
      }
      watchSent();
    };
    const watchSent = () => {
      if (sentTimer !== null || inFlightRef.current.size === 0) return;
      sentTimer = window.setTimeout(settleSent, SENT_CHECK_MS);
    };
    // Pausing one that could not run and resuming it is asking for another go,
    // however quickly the two follow each other. One still on its way out is
    // `settleSent`'s to take back first, or it would go twice.
    const forgetPaused = () => {
      const paused = readPrompts().filter((prompt) => prompt.paused).map(attemptKey);
      triedRef.current = withoutTried(
        triedRef.current,
        paused.filter((attempt) => !inFlightRef.current.has(attempt)),
      );
    };
    const onStorage = (event: StorageEvent) => event.key === PROMPTS_KEY && forgetPaused();
    window.addEventListener(PROMPTS_CHANGED_EVENT, forgetPaused);
    window.addEventListener("storage", onStorage);
    const tick = () => {
      void isControlWindow()
        .then((owns) => {
          if (owns) runDue();
        })
        .catch((e: unknown) => {
          // Said once: failing here means no window runs the schedule at all,
          // which is worth knowing, and not worth knowing every 20 seconds.
          if (warned) return;
          warned = true;
          setSystemMessage(`Scheduled prompts are paused: ${String(e)}.`);
        });
    };
    const runDue = () => {
      const now = new Date();
      const minute = Math.floor(now.getTime() / 60_000);
      for (const prompt of dueOneOffs(readPrompts(), now, heldPrompt())) {
        // By what was tried, not by id: an edit after a failed attempt is a
        // new thing to try.
        const attempt = attemptKey(prompt);
        if (wasTried(triedRef.current, prompt)) continue;
        // Reworded while the old text is on its way: `settleSent` takes that
        // back first, and the next tick sends this one.
        if (inFlightRef.current.has(attempt) || startingRef.current.has(attempt)) continue;
        triedRef.current = withTried(triedRef.current, prompt);
        startingRef.current.add(attempt);
        void runScheduledRef
          .current(prompt)
          .then((handoff) => {
            if (handoff === null) return;
            inFlightRef.current.set(attempt, { ...handoff, text: prompt.text });
            watchSent();
          })
          .finally(() => startingRef.current.delete(attempt));
      }
      const prompts = readPrompts();
      const liveIds = new Set(prompts.map((prompt) => prompt.id));
      for (const prompt of prompts) {
        if (!prompt.schedule || prompt.paused) continue;
        const parsed = parseCron(prompt.schedule);
        if (!parsed.ok || !cronMatches(parsed.cron, now)) continue;
        // Claimed in the shared store, not this window's memory: a window that
        // takes the schedule over mid-minute sees what the last one fired.
        const local = parsed.cron.hourAny ? null : toLocalInput(now.toISOString());
        const claimed = claimMinute(readFired(), prompt.id, minute, liveIds, local);
        if (claimed === null) continue;
        writeFired(claimed);
        void runScheduledRef.current(prompt);
      }
    };
    // Well under a minute, so a tick lands inside every minute even when the
    // timer is throttled in a hidden window.
    const timer = window.setInterval(tick, SCHEDULE_TICK_MS);
    tick();
    // Picks up what an earlier run of this effect left in flight.
    watchSent();
    return () => {
      window.removeEventListener(PROMPTS_CHANGED_EVENT, forgetPaused);
      window.removeEventListener("storage", onStorage);
      window.clearInterval(timer);
      if (sentTimer !== null) window.clearTimeout(sentTimer);
    };
  }, []);

  /**
   * A session calling mangouste's MCP tools (see `lib/sessionControl.ts`).
   *
   * One window at a time, like the clock: the backend sends each call only to
   * the window `isControlWindow` names, and the listener is scoped to its own.
   * Every call is answered, success or not, because the session's tool call
   * is blocked on the reply until the bridge gives up on it.
   */
  const handleControl = useCallback(
    async (request: ControlRequest): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> => {
      const caller = callerOf(request);
      const now = new Date();
      switch (request.tool) {
        case "schedule_prompt": {
          const prompts = readPrompts();
          const planned = planSchedule(request.arguments, caller, prompts, now, newPromptId());
          if (!planned.ok) return planned;
          writePrompts([...prompts, planned.value]);
          setSystemMessage(`A session scheduled “${planned.value.label}”.`);
          return { ok: true, result: describeScheduled([planned.value], now, caller)[0] };
        }
        case "list_scheduled":
          return { ok: true, result: describeScheduled(readPrompts(), now, caller) };
        case "cancel_scheduled": {
          const prompts = readPrompts();
          const id = planCancel(request.arguments, prompts, caller);
          if (!id.ok) return id;
          writePrompts(removePrompt(prompts, id.value));
          return { ok: true, result: { cancelled: id.value } };
        }
        case "new_session": {
          const plan = planNewSession(request.arguments, caller);
          if (!plan.ok) return plan;
          const root = await repoRoot(plan.value.project);
          const tab: ChatTab = {
            ...newSessionTab(root),
            sessionId: null,
            surface: "chat",
            permissionMode: controlSpawnMode(permissionMode),
          };
          setTabs((current) => [...current, tab]);
          deliverDirect(tab.id, plan.value.text);
          if (plan.value.focus) {
            setActiveRepo(root);
            setActiveTab(tab.id);
          }
          setSystemMessage(`A session opened a new session in ${repoLabel(root)}.`);
          return { ok: true, result: { opened: true, project: root } };
        }
        case "fork_session": {
          const plan = planFork(request.arguments, caller);
          if (!plan.ok) return plan;
          const known = findSession(sessionGroupsRef.current, plan.value.session);
          const cwd = (plan.value.session === caller.sessionId ? caller.cwd : null) ?? known?.cwd;
          if (!cwd) return { ok: false, error: "mangouste does not know where that session lives" };
          // Keyed by the repo root, as a resume from the sidebar is: the raw cwd
          // (a subdirectory, or the physical side of a symlinked workspace) puts
          // the tab on a strip that is never the active one.
          const root = await repoRoot(cwd);
          const tab: ChatTab = {
            ...newSessionTab(root),
            sessionId: null,
            surface: "chat",
            // The parent's transcript is what the fork opens on.
            resumeFile: known?.file ?? null,
            forkFrom: plan.value.session,
            permissionMode: controlSpawnMode(permissionMode),
          };
          setTabs((current) => [...current, tab]);
          if (plan.value.text) deliverDirect(tab.id, plan.value.text);
          if (plan.value.focus) {
            setActiveRepo(root);
            setActiveTab(tab.id);
          }
          setSystemMessage(`A session forked itself into a new tab in ${repoLabel(cwd)}.`);
          return { ok: true, result: { forkedFrom: plan.value.session, project: cwd } };
        }
        default:
          return { ok: false, error: `unknown tool ${String(request.tool)}` };
      }
    },
    [newSessionTab, deliverDirect, permissionMode],
  );
  const handleControlRef = useRef(handleControl);
  useEffect(() => {
    handleControlRef.current = handleControl;
  });
  useEffect(() => {
    const unlisten = onControlRequest((request) => {
      void handleControlRef.current(request)
        .catch((e: unknown) => ({ ok: false as const, error: `mangouste failed: ${String(e)}` }))
        .then((outcome) => controlRespond(request.id, outcome))
        .catch(() => {
          // The bridge has already given up on this call; nothing waits for it.
        });
    });
    // Claimed only once subscribed: before that, a call routed here would
    // reach nobody and wait out the bridge's reply timeout.
    void unlisten.then(() => claimControl()).catch(() => {});
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  // Follow the front tab, so the status panel describes what you are looking at.
  useEffect(() => {
    setLiveSessionId(activeChat?.sessionId ?? null);
  }, [activeChat?.sessionId]);

  /**
   * Clear the transport state when nothing in front is going to push it.
   *
   * Switching between chat panes corrects itself: each pane re-pushes when its
   * `onPhase`/`onStats` prop flips to the live handler. Switching to anything
   * else pushes nothing, so the panel would go on reporting the previous
   * conversation — its model, its context, its spend, its phase frozen mid
   * `streaming` — under the session id of the tab you are actually looking at.
   * The title-sync effect above refills what the scan does know about that one.
   */
  useEffect(() => {
    if (paneChat) return;
    setPhase("idle");
    setChatStats({
      sessionId: activeChat?.sessionId ?? null,
      model: null,
      contextTokens: 0,
      costUsd: null,
      title: null,
    });
  }, [paneChat, activeChat?.sessionId]);

  /* ---------- menus ---------- */

  /** The file tab in front. What File ▸ Save acts on. */
  const activeFile = currentTab?.kind === "file" ? currentTab : null;

  const saveActiveFile = useCallback(() => {
    if (activeFile) void fileSaversRef.current.get(activeFile.path)?.();
  }, [activeFile]);

  const formatActiveFile = useCallback(() => {
    if (!activeFile) return;
    void fileFormattersRef.current.get(activeFile.path)?.();
  }, [activeFile]);

  /** Ask for a directory. Cancelling resolves to null, which is not an error. */
  const pickDirectory = useCallback(
    async (title: string): Promise<string | null> => {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title,
        defaultPath: workspaceRoot || undefined,
      }).catch(() => null);
      return typeof picked === "string" ? picked : null;
    },
    [workspaceRoot],
  );

  const openRepoFromDisk = useCallback(async () => {
    const picked = await pickDirectory("Open repository");
    if (picked) await startNewSession(picked);
  }, [pickDirectory, startNewSession]);

  const pickWorkspaceRoot = useCallback(async () => {
    const picked = await pickDirectory("Workspace root to scan for repos");
    if (picked) setWorkspaceRoot(picked);
  }, [pickDirectory]);

  /** Only the tabs the strip is showing: "others" and "all" mean those. */
  const visibleTabs = useMemo(
    () => tabs.filter((tab) => tabInRepo(tab, activeRepo)),
    [tabs, activeRepo],
  );

  /** `visibleTabs` split across the two strips, in strip order. */
  const sessionTabs = useMemo(
    () => visibleTabs.filter((tab) => tabRow(tab) === "session"),
    [visibleTabs],
  );
  const viewTabs = useMemo(
    () => visibleTabs.filter((tab) => tabRow(tab) === "view"),
    [visibleTabs],
  );

  /** Both strips' container, for the two things only the DOM can answer. */
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  /**
   * A plain vertical wheel scrolls the strip sideways, as in Firefox.
   *
   * Chrome redirects a vertical wheel onto an element that can only scroll
   * horizontally; WebKitGTK does not, so on the platform this app actually
   * ships to the strip is unreachable by wheel without this. Registered by
   * hand rather than through `onWheel` because React attaches wheel listeners
   * passively at the root, where `preventDefault` is a no-op and the page
   * behind the strip scrolls instead.
   */
  useEffect(() => {
    const strips = tabStripRef.current;
    if (!strips) return;
    // On the container rather than on each strip: the view row comes and goes
    // with its tabs, and a listener bound to it would need rebinding each time.
    const onWheel = (event: WheelEvent) => {
      const strip = (event.target as Element | null)?.closest<HTMLElement>(".tab-strip");
      if (!strip) return;
      // A trackpad's sideways component already reaches the strip as deltaX;
      // taking deltaY as well would double every diagonal flick.
      if (event.deltaX !== 0) return;
      // Nothing to scroll: let the event through rather than swallowing it.
      if (strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      // GTK reports wheel notches in lines, not pixels, and a line is one tab
      // width of nothing. 16 is the line height the rest of the strip is sized
      // against, which makes one notch roughly one tab.
      const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE;
      strip.scrollLeft += event.deltaY * (lines ? 16 : 1);
    };
    strips.addEventListener("wheel", onWheel, { passive: false });
    return () => strips.removeEventListener("wheel", onWheel);
  }, []);

  /**
   * Keep the front tab on screen.
   *
   * Focus moves from places that are not a click on the strip — the close path
   * picking the tab you were last on, a chord, the sessions rail — and any of
   * them can land on a tab scrolled out of view, which reads as the centre pane
   * changing under a strip that did not. `nearest` on both axes so a strip that
   * already shows the tab does not move, and the page does not scroll.
   */
  useEffect(() => {
    const front = tabStripRef.current?.querySelector('.tab[data-active="true"]');
    front?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab, visibleTabs]);

  /**
   * Close every visible tab but one.
   *
   * Each goes through `closeTab`, so an unsaved editor still asks. The prompt
   * holds one tab at a time, so a second dirty file simply stays open — which is
   * the safe direction to fail in.
   */
  const closeTabsExcept = useCallback(
    (keepId: string | null) => {
      // The tab in front last, so its successor is picked from what is left.
      for (const tab of closingOrder(visibleTabs, activeTabRef.current)) {
        if (tab.id !== keepId) closeTab(tab.id);
      }
    },
    [visibleTabs, closeTab],
  );

  const startRename = useCallback((tabId: string, sessionId: string, label: string) => {
    renameDoneRef.current = false;
    setRenaming({ id: tabId, sessionId, value: label });
  }, []);

  /** What `tabMenu` needs; the menu's shape lives in `panes/menus.ts`. */
  const tabMenuContext = useMemo<TabMenuContext>(
    () => ({
      label: (tab) => (tab.kind === "chat" ? chatLabel(tab) : tab.label),
      visibleCount: visibleTabs.length,
      hasUnsavedChanges: (path) => Boolean(dirtyFiles[path]),
      activeRepo,
      onClose: closeTab,
      onCloseOthers: closeTabsExcept,
      onRename: startRename,
      onSave: (path) => void fileSaversRef.current.get(path)?.(),
      onNewSession: openNewChatTab,
      onOpenToSide: openToSide,
      inSplit: (id) => splitOnScreen && inSplit(sessionSplit, id),
      onUnsplit: unsplitSessions,
    }),
    [
      chatLabel,
      visibleTabs.length,
      dirtyFiles,
      activeRepo,
      closeTab,
      closeTabsExcept,
      startRename,
      openNewChatTab,
      openToSide,
      splitOnScreen,
      sessionSplit,
      unsplitSessions,
    ],
  );

  /**
   * Every action, declared once.
   *
   * The chord string is the binding as well as the label — `runChord` parses the
   * same text the accelerator column prints — so a rename cannot leave the
   * keyboard answering the old one. `checked` and `disabled` live here too,
   * which is what lets a menu row and its keystroke agree about whether an
   * action is available at all.
   */
  const commands = useMemo<Command[]>(
    () => [
      {
        id: ID.newSession,
        label: "New Session",
        chord: CHORD.newSession,
        shellFirst: true,
        disabled: !activeRepo,
        run: () => activeRepo && openNewChatTab(activeRepo),
      },
      {
        id: ID.newWindow,
        label: "New Window",
        chord: CHORD.newWindow,
        run: () => void openWindow(),
      },
      {
        id: ID.newTerminal,
        label: "New Terminal",
        chord: CHORD.newTerminal,
        run: () => {
          showTerminal();
          terminalActions.current?.newTab();
        },
      },
      {
        id: ID.openRecent,
        label: "Open Repo or File…",
        chord: CHORD.quickOpen,
        // A toggle, as the chord has always been: Ctrl+P closes the palette it
        // opened. The menu row reads as "open", and opening an open palette is
        // the one case where that differs — worth it to keep the chord honest.
        run: () => togglePalette(""),
      },
      {
        id: ID.commandPalette,
        label: "Command Palette…",
        chord: CHORD.commandPalette,
        run: () => togglePalette(COMMAND_PREFIX),
      },
      { id: ID.openRepo, label: "Open Repository…", run: () => void openRepoFromDisk() },
      {
        id: ID.workspaceRoot,
        label: "Change Workspace Root…",
        run: () => void pickWorkspaceRoot(),
      },
      {
        id: ID.save,
        label: "Save",
        chord: CHORD.save,
        disabled: !activeFile || !dirtyFiles[activeFile.path],
        run: saveActiveFile,
      },
      {
        id: ID.closeTab,
        label: "Close Tab",
        chord: CHORD.closeTab,
        shellFirst: true,
        disabled: !activeTab,
        run: () => activeTab && closeTab(activeTab),
      },
      {
        id: ID.settings,
        label: "Settings…",
        chord: CHORD.settings,
        run: () => {
          setSettingsSection("general");
          setSettingsOpen((open) => !open);
        },
      },
      { id: ID.exit, label: "Exit", run: () => void closeWindow() },

      {
        id: ID.goToLine,
        label: "Go to Line…",
        chord: CHORD.goToLine,
        // Ctrl+G is readline's abort.
        shellFirst: true,
        disabled: !activeFile,
        run: () => togglePalette(LINE_PREFIX),
      },
      {
        id: ID.formatDocument,
        label: "Format Document",
        chord: CHORD.format,
        disabled: !activeFile,
        run: formatActiveFile,
      },
      {
        id: ID.copyActivePath,
        label: "Copy Path of Active File",
        disabled: !activeFile,
        run: () => activeFile && void copyText(activeFile.path),
      },
      {
        id: ID.copySessionId,
        label: "Copy Session Id",
        disabled: !liveSessionId,
        run: () => liveSessionId && void copyText(liveSessionId),
      },

      ...ACTIVITY_ITEMS.map((item) => ({
        id: item.id,
        label: item.label,
        chord: item.hint,
        checked: sidebarView === item.view && !leftCollapsed,
        run: () => {
          setSidebarView(item.view);
          setLeftCollapsed(false);
          if (item.view === "search") focusSearch();
        },
      })),
      {
        id: ID.dashboard,
        label: "Dashboard",
        chord: CHORD.dashboard,
        checked: activeTab === DASHBOARD_TAB,
        run: openDashboard,
      },
      {
        id: ID.wordWrap,
        label: "Word Wrap",
        chord: CHORD.wordWrap,
        checked: wrapping,
        disabled: !activeFile,
        run: () => setWordWrap(!wrapping),
      },
      {
        id: ID.blame,
        label: "Git Blame",
        checked: blaming,
        disabled: !activeFile,
        run: () => setBlameShown(!blaming),
      },
      {
        id: ID.toggleSidebar,
        label: "Sidebar",
        chord: CHORD.toggleSidebar,
        checked: !leftCollapsed,
        run: () => setLeftCollapsed((collapsed) => !collapsed),
      },
      {
        id: ID.toggleTerminal,
        label: "Terminal Panel",
        chord: CHORD.toggleTerminal,
        checked: terminalVisible,
        run: toggleTerminal,
      },
      {
        id: ID.debugLog,
        label: "Session Debug Log",
        checked: debugOpen,
        disabled: !paneChat,
        run: () => setDebugOpen((open) => !open),
      },
      // One command per theme, so the menu can tick the active one. Generated
      // from the same list the settings pane reads: adding a theme is a
      // regeneration of themes.css, not an edit in three places.
      {
        id: ID.themeSystem,
        label: "Follow Desktop",
        checked: theme === SYSTEM,
        run: () => setTheme(SYSTEM),
      },
      ...THEME_LIST.map((option) => ({
        id: themeCommandId(option.id),
        label: option.label,
        checked: theme === option.id,
        run: () => setTheme(option.id),
      })),
      {
        id: ID.zoomIn,
        label: "Zoom In",
        chord: CHORD.zoomIn,
        run: () => setZoom((current) => stepZoom(current, 1)),
      },
      {
        id: ID.zoomOut,
        label: "Zoom Out",
        chord: CHORD.zoomOut,
        run: () => setZoom((current) => stepZoom(current, -1)),
      },
      {
        id: ID.zoomReset,
        // The live percentage is why this label is built here and not in the
        // menu module: the menus describe structure, not state.
        label: `Reset Zoom (${Math.round(zoom * 100)}%)`,
        chord: CHORD.zoomReset,
        disabled: zoom === DEFAULT_ZOOM,
        run: () => setZoom(DEFAULT_ZOOM),
      },
      {
        id: ID.fullScreen,
        label: "Full Screen",
        chord: CHORD.fullScreen,
        run: () => void toggleFullScreen(),
      },

      {
        id: ID.splitSession,
        label: "Split Session Right",
        chord: CHORD.splitSession,
        // Ctrl+\ is SIGQUIT to a shell.
        shellFirst: true,
        // With a file in front this puts the file beside the last session.
        disabled: (!activeChat && currentTab?.kind !== "file") || splitOnScreen,
        run: () => splitSessionRight(),
      },
      {
        id: ID.unsplitSessions,
        label: "Unsplit",
        disabled: !splitOnScreen,
        run: unsplitSessions,
      },
      {
        id: ID.splitTerminal,
        label: "Split Terminal Right",
        chord: CHORD.splitTerminal,
        run: () => {
          showTerminal();
          terminalActions.current?.split();
        },
      },
      {
        id: ID.splitTerminalDown,
        label: "Split Terminal Down",
        chord: CHORD.splitTerminalDown,
        run: () => {
          showTerminal();
          terminalActions.current?.splitDown();
        },
      },
      {
        id: ID.closeTerminalPane,
        label: "Close Terminal Pane",
        chord: CHORD.closeTerminal,
        // Only a pane you can see. The panel stays mounted while hidden, so
        // from anywhere the chord used to end the shell running out of sight.
        disabled: !terminalVisible,
        run: () => terminalActions.current?.closePane(),
      },
      {
        id: ID.dockToggle,
        // Named for where it goes, not where it is — the same wording the
        // panel's own right-click uses, and a toggle like the chord always was.
        label: terminalDock === "right" ? "Move Terminal to the Bottom" : "Move Terminal to the Right",
        chord: CHORD.dockTerminal,
        run: () => setTerminalDock(terminalDock === "right" ? "bottom" : "right"),
      },

      {
        id: ID.shortcuts,
        label: "Keyboard Shortcuts",
        run: () => setShortcutsOpen(true),
      },
      { id: ID.documentation, label: "Documentation", run: () => void openExternal(REPO_URL) },
      { id: ID.reportIssue, label: "Report an Issue", run: () => void openExternal(ISSUES_URL) },
      {
        id: ID.checkUpdates,
        label: "Check for Updates…",
        run: () => updateActions.current?.check(),
      },
      { id: ID.about, label: "About mangouste", run: () => setAboutOpen(true) },
    ],
    [
      activeRepo,
      openNewChatTab,
      showTerminal,
      openRepoFromDisk,
      pickWorkspaceRoot,
      activeFile,
      dirtyFiles,
      saveActiveFile,
      formatActiveFile,
      activeTab,
      closeTab,
      liveSessionId,
      sidebarView,
      leftCollapsed,
      openDashboard,
      terminalVisible,
      toggleTerminal,
      debugOpen,
      activeChat,
      theme,
      zoom,
      terminalDock,
      splitOnScreen,
      splitSessionRight,
      unsplitSessions,
      togglePalette,
      wrapping,
      blaming,
    ],
  );

  /** What the palette offers: everything but the rows that would open it again. */
  const paletteCommands = useMemo(
    () => commands.filter(({ id }) => id !== ID.openRecent && id !== ID.commandPalette),
    [commands],
  );
  const openFilePaths = useMemo(
    () => visibleTabs.flatMap((tab) => (tab.kind === "file" ? [tab.path] : [])),
    [visibleTabs],
  );
  const barMenus = useMemo(() => buildBarMenus(commands), [commands]);
  const viewMenu = useCallback(() => viewEntries(commands), [commands]);

  /**
   * The one keyboard entry point.
   *
   * `runChord` walks the registry and parses the same chord string the menus
   * print, so there is no second copy of the matcher to drift from the labels.
   * Commands marked `shellFirst` are dropped when the keystroke landed in a
   * terminal, which is the whole of the readline exception.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const eligible = inTerminal(event)
        ? commands.filter((command) => !claimedByShell(command))
        : commands;
      if (!runChord(eligible, event)) return;
      // Swallowed, not just defaulted: xterm listens on its own textarea, so an
      // unstopped Ctrl+Shift+T reaches the shell as a control byte as well as
      // opening a tab. Capture phase below is what gets us here first.
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [commands]);

  useEffect(() => {
    menu.setFallback(() => appEntries(commands));
    return () => menu.setFallback(null);
  }, [menu, commands]);

  /**
   * One tab in either strip. Both rows share every behaviour (focus, menu,
   * middle-click close, drag), so the row is only which list the tab is in.
   */
  const renderTab = (tab: Tab) => {
    const label = tab.kind === "chat" ? chatLabel(tab) : tab.label;
    const dirty = tab.kind === "file" && Boolean(dirtyFiles[tab.path]);
    return (
      <div
        key={tab.id}
        className="tab"
        data-kind={tab.kind}
        data-dirty={dirty || undefined}
        data-active={tab.id === activeTab}
        data-dragging={dragTab === tab.id}
        data-drop={dropHint?.id === tab.id ? dropHint.side : undefined}
        // Dragging owns mousedown, which would make selecting
        // text inside the rename input impossible.
        draggable={renaming?.id !== tab.id}
        onClick={() => setActiveTab(tab.id)}
        onContextMenu={(event) => {
          setActiveTab(tab.id);
          menu.openContextMenu(event, tabMenu(tab, tabMenuContext));
        }}
        onAuxClick={(event) => {
          // Middle-click closes, as in VSCode.
          if (event.button === 1) {
            event.preventDefault();
            closeTab(tab.id);
          }
        }}
        onDragStart={(event) => {
          dragTabRef.current = tab.id;
          setDragTab(tab.id);
          event.dataTransfer.effectAllowed = "move";
          // WebKitGTK will not begin a drag with an empty payload.
          event.dataTransfer.setData("text/plain", tab.id);
        }}
        onDragOver={(event) => {
          const dragging = dragTabRef.current;
          if (!dragging || dragging === tab.id) return;
          // Each row reorders within itself: a file dropped among sessions
          // would only jump back to its own row, which reads as a failed drop.
          const from = tabsRef.current.find((candidate) => candidate.id === dragging);
          if (!from || tabRow(from) !== tabRow(tab)) return;
          // Without preventDefault this is not a drop target and
          // onDrop never fires at all.
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const side = dropSide(event);
          setDropHint((current) =>
            current?.id === tab.id && current.side === side
              ? current
              : { id: tab.id, side },
          );
        }}
        onDragLeave={() =>
          setDropHint((current) => (current?.id === tab.id ? null : current))
        }
        onDrop={(event) => {
          const dragging = dragTabRef.current;
          const from = tabsRef.current.find((candidate) => candidate.id === dragging);
          // A file dropped on a session tab is not a reorder: it bubbles to the
          // session row, which opens it to the side.
          if (!dragging || !from || tabRow(from) !== tabRow(tab)) return;
          event.preventDefault();
          event.stopPropagation();
          moveTab(dragging, tab.id, dropSide(event));
          endDrag();
        }}
        onDragEnd={endDrag}
        title={tab.kind === "file" ? tab.path : label}
      >
        {/* The dot is read off the stream, so only a pane has one.
            A terminal session gets a mark of its own rather than a
            dot stuck on "idle" forever, which would read as a status
            rather than as the absence of one. */}
        {tab.kind === "chat" && tab.surface === "chat" && (
          <span
            className="status-dot"
            data-status={tabStatus[tab.id] ?? "idle"}
            title={tabStatus[tab.id] ?? "idle"}
          />
        )}
        {tab.kind === "chat" && tab.surface === "terminal" && (
          <span className="tab-terminal" title="claude, in a terminal">
            ❯
          </span>
        )}
        <TabGlyph tab={tab} />
        {renaming?.id === tab.id ? (
          <input
            className="tab-rename-input"
            value={renaming.value}
            autoFocus
            onFocus={(event) => event.target.select()}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) =>
              setRenaming({ ...renaming, value: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                renameDoneRef.current = true;
                commitRename(renaming.sessionId, renaming.value);
              } else if (event.key === "Escape") {
                renameDoneRef.current = true;
                setRenaming(null);
              }
            }}
            onBlur={() => {
              if (renameDoneRef.current) return;
              commitRename(renaming.sessionId, renaming.value);
            }}
          />
        ) : (
          <span className="tab-label">{label}</span>
        )}
        {/* Renaming needs a transcript to write to, so a session
            that has not announced its uuid yet has no pencil. */}
        {tab.kind === "chat" && tab.sessionId && renaming?.id !== tab.id && (
          <span
            className="rename"
            title="Rename session"
            onClick={(event) => {
              event.stopPropagation();
              renameDoneRef.current = false;
              setRenaming({ id: tab.id, sessionId: tab.sessionId!, value: label });
            }}
          >
            <PencilIcon />
          </span>
        )}
        <span
          className="close"
          title={dirty ? "Unsaved changes. Click to close" : `Close (${formatChord(CHORD.closeTab)})`}
          onClick={(event) => {
            event.stopPropagation();
            closeTab(tab.id);
          }}
        >
          <ClearIcon />
        </span>
      </div>
    );
  };

  return (
    <div className="app">
      <div
        className="titlebar"
        onContextMenu={(event) => menu.openContextMenu(event, ["app"])}
      >
        <MongooseLogo className="brand-logo" />
        <MenuBar menus={barMenus} />
        <button
          className="repo-button"
          onClick={() => setPalette("")}
          title="Open a repo or file"
        >
          {/* `pop()` on a split never returns undefined, only "" — so `||`. */}
          <span className="repo-name">{activeRepo.split("/").pop() || "select a repo"}</span>
          <span className="repo-hint">{formatChord(CHORD.quickOpen)}</span>
        </button>
      </div>

      <div className="workbench">
        {/* The rail sits outside the sidebar so it survives a collapse: it is
            what you click to bring the sidebar back. */}
        <div
          className="activity-bar"
          role="tablist"
          aria-label="Sidebar views"
          onContextMenu={(event) => menu.openContextMenu(event, viewMenu())}
        >
          {ACTIVITY_ITEMS.map(({ view, label, hint, Glyph }) => {
            const active = sidebarView === view && !leftCollapsed;
            return (
              <button
                key={view}
                className="activity-item"
                role="tab"
                aria-selected={active}
                aria-label={label}
                data-active={active}
                data-dirty={(view === "prompts" && dirtyFiles[PROMPT_DRAFT]) || undefined}
                onClick={() => toggleSidebarView(view)}
                title={`${label} (${formatChord(hint)})`}
              >
                <Glyph />
              </button>
            );
          })}
          {/* App-wide toggles rather than sidebar views: pinned to the foot of
              the rail, the way VSCode keeps accounts and settings there. */}
          <div className="activity-footer">
            <button
              className="activity-item"
              aria-label="Dashboard"
              data-active={activeTab === DASHBOARD_TAB}
              onClick={openDashboard}
              title={`Dashboard: all sessions, cost and tokens (${formatChord(CHORD.dashboard)})`}
            >
              <DashboardIcon />
            </button>
            <button
              className="activity-item"
              aria-label="Toggle terminal"
              data-active={terminalVisible}
              onClick={toggleTerminal}
              title={`Toggle terminal (${formatChord(CHORD.toggleTerminal)})`}
            >
              <TerminalIcon />
            </button>
            <button
              className="activity-item"
              aria-label="Remote control"
              onClick={startRemoteControl}
              title="Remote control: run `claude remote-control` in this repo's terminal, to drive sessions from claude.ai or the Claude app"
            >
              <RemoteControlIcon />
            </button>
            <button
              className="activity-item"
              aria-label="Settings"
              onClick={() => {
                setSettingsSection("general");
                setSettingsOpen(true);
              }}
              title={`Settings (${formatChord(CHORD.settings)})`}
            >
              <SettingsIcon />
            </button>
          </div>
        </div>

        <div
          className="sidebar"
          style={{
            width: leftCollapsed ? 0 : leftWidth,
            flex: `0 0 ${leftCollapsed ? 0 : leftWidth}px`,
            // Collapsed panes must not keep a tab stop or a visible border.
            display: leftCollapsed ? "none" : "flex",
          }}
        >
          {/* Both views stay mounted and the inactive one is hidden with
              `display`: unmounting the SCM pane would throw away a half-typed
              commit message and the loaded history on every glance at the
              tree, and remounting it re-runs the whole git read. */}
          <div
            className="sidebar-view"
            style={{ display: sidebarView === "explorer" ? "flex" : "none" }}
          >
            {activeRepo && (
              <PaneBoundary label="explorer">
                <ExplorerStack
                  repo={activeRepo}
                  onOpenFile={openFileHere}
                  onSearchIn={searchIn}
                  selectedPath={selectedFile}
                  revealRequest={treeReveal}
                  onPathRenamed={handlePathRenamed}
                  onPathDeleted={handlePathDeleted}
                  hasUnsavedEdits={hasUnsavedEdits}
                  refreshToken={gitRefresh}
                  visible={sidebarView === "explorer" && !leftCollapsed}
                />
              </PaneBoundary>
            )}
          </div>
          {/* Mounted like the other two, and for a sharper reason: a sweep of a
              large repo is seconds of IO, and unmounting would throw the results
              away every time you clicked into the tree to read one of them. */}
          <div
            className="sidebar-view"
            style={{ display: sidebarView === "search" ? "flex" : "none" }}
          >
            <PaneBoundary label="find and replace">
              <SearchPane
                root={activeRepo}
                focusToken={searchFocus}
                onOpenMatch={openMatch}
                scope={searchScope}
              />
            </PaneBoundary>
          </div>
          <div
            className="sidebar-view"
            style={{ display: sidebarView === "git" ? "flex" : "none" }}
          >
            {activeRepo && (
              <PaneBoundary label="source control">
                <GitPane
                  cwd={activeRepo}
                  refreshToken={gitRefresh}
                  visible={sidebarView === "git"}
                  onShowDiff={showDiffHere}
                  onOpenFile={openFileHere}
                  onPulled={pulledHere}
                  onChanged={bumpGitRefresh}
                />
              </PaneBoundary>
            )}
          </div>
          <div
            className="sidebar-view"
            style={{ display: sidebarView === "prompts" ? "flex" : "none" }}
          >
            <PaneBoundary label="prompts">
              <QuickPromptsPane
                onRun={handleRunPrompt}
                target={activeChat ? chatLabel(activeChat) : null}
                projects={promptProjects}
                visible={sidebarView === "prompts" && !leftCollapsed}
                onOpenSession={openRunSession}
                onDirtyChange={handlePromptDirty}
                onRegisterSave={registerPromptSave}
              />
            </PaneBoundary>
          </div>
          {/* A rail view of its own rather than a fourth section under Source
              Control: what is staged and what a commit did are two questions,
              and the one that scrolls back through the year must not push the
              staging list off the top of the pane to do it. */}
          <div
            className="sidebar-view"
            style={{ display: sidebarView === "history" ? "flex" : "none" }}
          >
            {activeRepo && (
              <PaneBoundary label="git history">
                <HistoryPane
                  cwd={activeRepo}
                  layout="sidebar"
                  refreshToken={gitRefresh}
                  visible={sidebarView === "history"}
                  onShowDiff={showDiffHere}
                  onOpenFile={openFileHere}
                  onOpenInTab={() => openHistory(activeRepo)}
                />
              </PaneBoundary>
            )}
          </div>
        </div>

        {!leftCollapsed && <Resizer orientation="vertical" onDelta={resizeLeft} />}

        <div className="center-column">
          <div className="tab-strips" ref={tabStripRef}>
            <div
              className="tab-strip"
              data-row="session"
              {...sideDropTarget("file")}
              onContextMenu={(event) =>
                menu.openContextMenu(event, [
                  activeRepo && {
                    label: "New Session in this Repo",
                    accelerator: CHORD.newSession,
                    run: () => openNewChatTab(activeRepo),
                  },
                  {
                    label: "Close All Tabs",
                    disabled: visibleTabs.length === 0,
                    run: () => closeTabsExcept(null),
                  },
                  "separator",
                  "app",
                ])
              }
            >
              {sessionTabs.map(renderTab)}
              <button
                className="tab-new"
                onClick={() => activeRepo && openNewChatTab(activeRepo)}
                title="New session in this repo"
              >
                +
              </button>
            </div>
            {/* Files and views only get a row once there is one: a strip of
                nothing would cost the centre pane 28px to say so. */}
            {viewTabs.length > 0 && (
              <div
                className="tab-strip"
                data-row="view"
                onContextMenu={(event) =>
                  menu.openContextMenu(event, [
                    {
                      label: "Close All Files and Views",
                      run: () =>
                        closingOrder(viewTabs, activeTab).forEach((tab) => closeTab(tab.id)),
                    },
                    "separator",
                    "app",
                  ])
                }
              >
                {viewTabs.map(renderTab)}
              </div>
            )}
          </div>

          <div
            className="center-body"
            ref={centerBody}
            // The one thing a dock change touches, besides which axis the stored
            // size applies to. The panel keeps its place among these children in
            // both directions, because React re-parenting it would unmount it and
            // its cleanup closes every pty behind it.
            style={{ flexDirection: terminalDock === "right" ? "row" : "column" }}
          >
            <div
              className="center-content"
              ref={centerContentRef}
              {...sideDropTarget("any")}
              // Side by side only while the pair is up. The two panes and the
              // divider are put in order with `order` rather than by moving
              // them, because moving a pane remounts it.
              style={splitOnScreen ? { flexDirection: "row" } : undefined}
            >
              {/* Every chat tab stays mounted: hiding is not unmounting, so a turn
                  keeps streaming while you read another session. */}
              {chatTabs.map((tab) => {
                const side = splitSide(tab.id);
                const shown = tab.id === activeTab || side !== null;
                return (
                <div
                  key={tab.id}
                  className="session-slot"
                  data-split={side ?? undefined}
                  data-active={side !== null && tab.id === activeTab}
                  // Capture, so the click that lands in the composer or the
                  // pty also moves focus to this side before it does anything.
                  onMouseDownCapture={side && tab.id !== activeTab ? () => setActiveTab(tab.id) : undefined}
                  style={{
                    display: shown ? "flex" : "none",
                    ...splitSlotStyle(side),
                    // Nothing may paint past a terminal's box: an xterm grid
                    // measured against a stale size would otherwise spill over
                    // whatever is below it, which is the same reason the panel
                    // at the bottom clips.
                    ...(tab.surface === "terminal" ? { overflow: "hidden" } : {}),
                  }}
                >
                  <PaneBoundary label={chatLabel(tab)}>
                  {tab.surface === "terminal" ? (
                    /* `claude` itself, in the place the pane would have been.
                       Not in the panel at the bottom: that one is for shells,
                       and its tabs are numbered because that is what a shell
                       needs. A session belongs in the strip with the rest of
                       the work.

                       Mounted on first activation rather than with the tab, so
                       a restored strip is not eight ptys and eight `claude`
                       processes at boot — the same bargain `cold` strikes for a
                       pane, differing only in that a pty has nothing to do
                       while it waits, so there is nothing to keep mounted.
                       Once up it stays up: the session keeps running while you
                       read another tab, as everything here does. */
                    !coldTabs.has(tab.id) &&
                    tab.sessionId && (
                      <TerminalPane
                        id={tab.id}
                        cwd={tab.cwd}
                        launch={claudeLaunch(tab.sessionId, tab.resumeFile)}
                        session={tab.sessionId}
                        refitToken={refitToken + tabActivation}
                        themeKey={theme}
                        focusRequest={tab.id === activeTab ? tabActivation : 0}
                        pasteRequest={pasteRequestFor(tab.id)}
                      />
                    )
                  ) : (
                    <ChatPane
                      chatId={tab.id}
                      cwd={tab.cwd}
                      visible={shown}
                      front={tab.id === activeTab}
                      cold={coldTabs.has(tab.id)}
                      resume={tab.sessionId ?? tab.forkFrom ?? null}
                      fork={tab.sessionId === null && tab.forkFrom !== undefined}
                      resumeFile={tab.resumeFile}
                      // A request names its session, so the pane for a different
                      // one ignores it instead of jumping.
                      anchor={chatAnchor?.sessionId === tab.sessionId ? chatAnchor : null}
                      onSessionId={sessionIdHandlerFor(tab.id)}
                      onOpenFile={openFileHere}
                      onOpenFileAt={openFileAt}
                      onRevealDir={revealDirHere}
                      onSystemMessage={setSystemMessage}
                      onPhase={tab.id === activeTab ? setPhase : noop}
                      onStatus={statusHandlerFor(tab.id)}
                      onStats={tab.id === activeTab ? handleChatStats : noop}
                      permissionMode={tab.permissionMode ?? permissionMode}
                      model={modelAlias}
                      onModel={setModelAlias}
                      feedback={feedback}
                      onFeedback={setFeedback}
                      effort={effort}
                      onEffort={setEffort}
                      initialDraft={tab.draft}
                      pasteRequest={pasteRequestFor(tab.id)}
                      directRequests={directRequests[tab.id]}
                      onHasDraft={handleHasDraft}
                    />
                  )}
                  </PaneBoundary>
                </div>
                );
              })}
              {splitOnScreen && (
                <div className="session-divider">
                  <Resizer orientation="vertical" onDelta={dragSessionSplit} />
                </div>
              )}
              {/* Where a dragged tab will land: always the right half, the
                  side "Open to the Side" puts a file on. */}
              {sideDrop && <div className="side-drop-preview" aria-hidden />}

              {/* File tabs stay mounted for the same reason chat tabs do: unmounting
                  one would throw away an unsaved draft on a tab switch, silently.
                  `front` is what keeps their Ctrl+S handlers from all firing,
                  including the one beside a session in the pair. */}
              {fileTabs.map((tab) => {
                const side = splitSide(tab.id);
                return (
                <div
                  key={tab.id}
                  className="session-slot"
                  data-split={side ?? undefined}
                  data-active={side !== null && tab.id === activeTab}
                  onMouseDownCapture={side && tab.id !== activeTab ? () => setActiveTab(tab.id) : undefined}
                  style={{
                    display: tab.id === activeTab || side !== null ? "flex" : "none",
                    ...splitSlotStyle(side),
                  }}
                >
                  <PaneBoundary label={tab.path}>
                    <Suspense fallback={<div className="editor-loading" />}>
                      <FileView
                        path={tab.path}
                        root={tab.cwd}
                        refreshToken={gitRefresh}
                        visible={tab.id === activeTab || side !== null}
                        front={tab.id === activeTab}
                        reveal={reveal?.path === tab.path ? reveal : undefined}
                        onRevealed={handleRevealed}
                        onDirtyChange={handleFileDirty}
                        onRegisterSave={registerFileSave}
                        onRegisterFormat={registerFileFormat}
                        onShowDiff={showDiffHere}
                        onOpenFile={openFileHere}
                      />
                    </Suspense>
                  </PaneBoundary>
                </div>
                );
              })}
              {/* Mounted like the file tabs, and hidden the same way: a page of
                  history is a repo-wide `git log`, and `visible` is what stops
                  a hidden one from re-running it. */}
              {historyTabs.map((tab) => (
                <div
                  key={tab.id}
                  style={{
                    display: tab.id === activeTab ? "flex" : "none",
                    flex: 1,
                    minHeight: 0,
                  }}
                >
                  <PaneBoundary label="history">
                    <HistoryPane
                      cwd={tab.cwd}
                      visible={tab.id === activeTab}
                      refreshToken={gitRefresh}
                      range={tab.range}
                      rangeNote={
                        tab.range && `Pulled into ${baseName(tab.cwd)}, newest first`
                      }
                      onShowDiff={showDiffHere}
                      onOpenFile={openFileHere}
                    />
                  </PaneBoundary>
                </div>
              ))}
              {currentTab?.kind === "diff" && (
                <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
                  <PaneBoundary label={currentTab.label}>
                    <DiffView patch={currentTab.patch} />
                  </PaneBoundary>
                </div>
              )}
              {/* Mounted per tab and kept mounted, like the chats: a changes
                  pane holds a scroll position in a patch and a file you chose
                  to read, and a repo switch must not throw either away. */}
              {tabs
                .filter(
                  (tab): tab is Extract<Tab, { kind: "changes" }> => tab.kind === "changes",
                )
                .map((tab) => (
                  <div
                    key={tab.id}
                    style={{
                      display: tab.id === activeTab ? "flex" : "none",
                      flex: 1,
                      minHeight: 0,
                    }}
                  >
                    <PaneBoundary label="changes">
                      <ChangesPane
                        cwd={tab.cwd}
                        file={tab.file}
                        seenAtMs={flags.seenAt(tab.sessionId)}
                        visible={tab.id === activeTab}
                      />
                    </PaneBoundary>
                  </div>
                ))}
              {currentTab?.kind === "dashboard" && (
                <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
                  <PaneBoundary label="dashboard">
                    <Dashboard
                      groups={sessionGroups}
                      onResume={handleResume}
                      onSelectRepo={handleSelectRepo}
                    />
                  </PaneBoundary>
                </div>
              )}
            </div>

            {terminalVisible && (
              <Resizer
                orientation={terminalDock === "right" ? "vertical" : "horizontal"}
                onDelta={dragTerminal}
              />
            )}
            {/* Hidden, never unmounted, and holding every repo's terminals at
                once: unmounting a pane runs its cleanup, which closes the pty and
                kills the shell, so neither Ctrl+` nor a repo switch may take a
                pane out of the tree. The toggle bumps `refitToken`, which re-runs
                fit() once the box has layout again. */}
            <TerminalPanel
              repo={activeRepo}
              visible={terminalVisible}
              size={terminalDock === "right" ? terminalWidth : terminalHeight}
              dock={terminalDock}
              refitToken={refitToken}
              themeKey={theme}
              onClose={hideTerminal}
              onRequestShow={showTerminal}
              onDock={setTerminalDock}
              onRegisterActions={registerTerminalActions}
            />
          </div>
        </div>

        <Resizer orientation="vertical" onDelta={(delta) => resizeRight(-delta)} />

        <div className="sidebar" style={{ width: rightWidth, flex: `0 0 ${rightWidth}px` }}>
          <PaneBoundary label="status">
            <StatusPanel
              groups={sessionGroups}
              cwd={activeRepo}
              stats={chatStats}
              refreshToken={gitRefresh}
              onManageAccounts={manageAccounts}
            />
          </PaneBoundary>
          <PaneBoundary label="sessions">
          <SessionsPane
            activeSessionId={liveSessionId}
            activeCwd={activeRepo}
            sessionOwners={sessionOwners}
            onGroups={handleGroups}
            onSelectRepo={handleSelectRepo}
            onResume={handleResume}
            onNewSession={handleNewSession}
            onOpenFile={openFileHere}
            onWatchChanges={openChanges}
            onContinueThread={handleContinueThread}
          />
          </PaneBoundary>
        </div>
      </div>

      {settingsOpen && (
        <Settings
          theme={theme}
          onTheme={setTheme}
          sessionSurface={sessionSurface}
          onSessionSurface={setSessionSurface}
          permissionMode={permissionMode}
          onPermissionMode={setPermissionMode}
          alertNeedsYou={alertNeedsYou}
          onAlertNeedsYou={setAlertNeedsYou}
          alertTurnDone={alertTurnDone}
          onAlertTurnDone={setAlertTurnDone}
          restoreTabs={restoreTabs}
          upstreamWatch={upstreamWatch}
          onUpstreamWatch={setUpstreamWatch}
          updateCheck={updateCheck}
          onUpdateCheck={setUpdateCheck}
          onRestoreTabs={setRestoreTabs}
          wordWrap={wrapping}
          onWordWrap={setWordWrap}
          blame={blaming}
          onBlame={setBlameShown}
          workspaceRoot={workspaceRoot}
          onWorkspaceRoot={setWorkspaceRoot}
          repoPath={activeRepo || null}
          initialSection={settingsSection}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {closePrompt && (
        <Sheet
          title="Save your changes?"
          className="sheet-narrow"
          onClose={() => setClosePrompt(null)}
          actions={
            <>
              <button
                className="button"
                onClick={() => {
                  forceCloseTab(closePrompt.id);
                  setClosePrompt(null);
                }}
              >
                Discard
              </button>
              <span className="spacer" />
              <button className="button" onClick={() => setClosePrompt(null)}>
                Keep editing
              </button>
              <button
                className="button button-primary"
                autoFocus
                onClick={() => void saveAndCloseTab(closePrompt.id, closePrompt.path)}
              >
                Save and close
              </button>
            </>
          }
        >
          <UnsavedFiles paths={[closePrompt.path]} root={activeRepo} />
        </Sheet>
      )}

      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}

      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}

      {palette !== null && (
        <Palette
          // Another prefix is another question, not a longer version of this one.
          key={palette}
          initial={palette}
          repos={repoEntries}
          commands={paletteCommands}
          root={activeRepo || null}
          openFiles={openFilePaths}
          hasActiveFile={activeFile !== null}
          onPickRepo={(path) => {
            void selectRepo(path);
            setPalette(null);
          }}
          onPickNewWindow={(path) => {
            setPalette(null);
            // A repo root, as `selectRepo` would make it: the new window's
            // restored tabs are matched against the root, not a subdirectory.
            const known = knownRepoRoot(path);
            void (known !== null ? Promise.resolve(known) : repoRoot(path)).then(
              (root) => openWindow(root),
            );
          }}
          onOpenFile={openFileAt}
          onGoToLine={(line, column) => activeFile && openFileAt(activeFile.path, line, column)}
          onClose={() => setPalette(null)}
        />
      )}

      {/* After every other dialog, so none of them can cover it: the window
          stays open until this is answered. */}
      {exitPrompt && (
        <Sheet
          title="Save your changes before leaving?"
          className="sheet-narrow"
          scrimRef={exitPromptRef}
          onClose={() => setExitPrompt(null)}
          actions={
            <>
              <button className="button" onClick={() => void forceCloseWindow()}>
                Discard and exit
              </button>
              <span className="spacer" />
              <button className="button" onClick={() => setExitPrompt(null)}>
                Keep editing
              </button>
              <button className="button button-primary" onClick={() => void saveAllAndExit(exitPrompt)}>
                {exitPrompt.length === 1 ? "Save and exit" : "Save all and exit"}
              </button>
            </>
          }
        >
          <UnsavedFiles paths={exitPrompt} root={activeRepo} />
        </Sheet>
      )}

      {/* Only a chat pane has a backend chat to log: a session in a pty talks
          to a terminal, not through the frames this drawer reads. */}
      {debugOpen && paneChat && (
        <DebugLog chatId={paneChat.id} onClose={() => setDebugOpen(false)} />
      )}

      <div
        className="statusbar"
        onContextMenu={(event) =>
          menu.openContextMenu(event, [
            activeRepo && {
              label: "Copy Repository Path",
              run: () => void copyText(activeRepo),
            },
            activeRepo && {
              label: "Reveal Repository",
              run: () => void revealPath(activeRepo),
            },
            liveSessionId && {
              label: "Copy Session Id",
              run: () => void copyText(liveSessionId),
            },
            paneChat && {
              label: "Session Debug Log",
              checked: debugOpen,
              run: () => setDebugOpen((open) => !open),
            },
            systemMessage && {
              label: "Dismiss Notice",
              run: () => setSystemMessage(null),
            },
            "separator",
            "app",
          ])
        }
      >
        {/* Branch first and leftmost, where VSCode puts it: it is the item the
            eye goes to, and the repo path after it is context for it rather
            than the other way round. */}
        <BranchStatus
          cwd={activeRepo}
          watch={upstreamWatch}
          onChanged={bumpGitRefresh}
          onPulled={pulledHere}
          onNotice={setSystemMessage}
          refreshToken={gitRefresh}
        />
        {/* Which window this is, drawn only past the first: the colour of the
            bar says two windows are not the same one, and this says which. */}
        {!isMainWindow() && (
          <span className="status-window" title="Sessions started here belong to this window">
            {windowName(windowLabel())}
          </span>
        )}
        <span className="status-repo">{activeRepo || "no repo"}</span>
        {liveSessionId && <span>session {liveSessionId.slice(0, 8)}</span>}
        {/* The technical answer to "why is nothing moving"; click for the
            full story — every frame, call and timing behind it. */}
        <span
          className="status-phase"
          data-phase={phase}
          data-clickable={Boolean(paneChat)}
          title={paneChat ? "Session debug log" : undefined}
          onClick={() => paneChat && setDebugOpen((open) => !open)}
        >
          {phase}
        </span>
        <span className="spacer" />
        {/* Process notices live here rather than in the transcript: they are
            about the CLI, not about the conversation. */}
        {systemMessage && (
          <span
            className="status-notice"
            title={systemMessage}
            onClick={() => setSystemMessage(null)}
          >
            {systemMessage}
          </span>
        )}
        {/* News about the app itself, which is why it sits with the editor's
            facts rather than with the repo's: it is not about what is in front.
            Draws nothing until there is a release worth naming. */}
        <UpdateStatus enabled={updateCheck} onRegister={registerUpdateActions} />
        {/* The editor's own facts, only while there is an editor in front. */}
        <EditorFacts />
        <span>{repos.length} repos</span>
      </div>
    </div>
  );
}
