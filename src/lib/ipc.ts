/** Typed wrappers over the Rust commands. One place to change if a signature moves. */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  AvailablePlugin,
  InstalledPlugin,
  Marketplace,
  PluginAction,
  PluginRun,
  PluginScope,
} from "./plugins";
import type { ProbeProcess } from "./processTree";
import type {
  Accounts,
  AskAnswer,
  Blame,
  BranchList,
  ChatStatus,
  ClaudeUsage,
  ClipboardImage,
  PermissionRequest,
  ClaudeFrame,
  Commit,
  CommitDetail,
  CommitFile,
  DirEntryInfo,
  FileBytes,
  FileText,
  Formatted,
  LogFilter,
  LogRange,
  ProjectGroup,
  PullOutcome,
  Release,
  ReplaceOutcome,
  RepoInfo,
  RepoStatus,
  SearchOptions,
  SearchOutcome,
  StartOptions,
  SessionHit,
  SessionChanges,
  SessionRecap,
  SessionTransition,
  SessionWindow,
  StatsSummary,
  TerminalInfo,
} from "./types";
import type { ControlRequest } from "./sessionControl";

/* ---------- external links ---------- */

/** Schemes the OS handler is allowed to see. Anything else stays in the app. */
const OPENABLE = /^(?:https?|mailto|tel):/i;

/**
 * Hand a link to the desktop's default application.
 *
 * The webview has nowhere to navigate to — `window.open` is inert inside it and
 * a plain anchor would replace the app itself — so every link has to leave
 * through the opener plugin. Resolves to `false` when the scheme is not one we
 * hand out or the platform refused, so callers can fall back to copying.
 */
export async function openExternal(url: string): Promise<boolean> {
  if (!OPENABLE.test(url)) return false;
  try {
    await openUrl(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Show a path in the desktop's file manager.
 *
 * Resolves to `false` when the platform has no handler or the path is gone, so
 * a menu item can stay quiet rather than raising a dialog nobody asked for.
 */
export async function revealPath(path: string): Promise<boolean> {
  try {
    await revealItemInDir(path);
    return true;
  } catch {
    return false;
  }
}

/* ---------- selection + clipboard ---------- */

export const primaryGet = () => invoke<string>("primary_get");
/** Resolves to `true` when PRIMARY ownership was actually taken. */
export const primarySet = (text: string) => invoke<boolean>("primary_set", { text });
export const clipboardGet = () => invoke<string>("clipboard_get");
export const clipboardSet = (text: string) => invoke<void>("clipboard_set", { text });
/** Returns null when the clipboard holds text rather than an image. */
export const clipboardImage = () => invoke<ClipboardImage | null>("clipboard_image");
/** An image file read, downscaled and encoded the way a pasted image is. */
export const imageFile = (path: string) => invoke<ClipboardImage>("image_file", { path });

/* ---------- sessions ---------- */

export const listSessions = () => invoke<ProjectGroup[]>("list_sessions");
export const readSessionTranscript = (file: string, limit?: number) =>
  invoke<ClaudeFrame[]>("read_session_transcript", { file, limit });

/**
 * The conversation around one byte offset — the other half of a search hit.
 *
 * `readSessionTranscript` answers "show me this session"; this answers "show me
 * this moment in it", which is what a transcript match actually found. Without
 * it a hit older than the pane's history limit is unreachable.
 */
export const readSessionWindow = (
  file: string,
  offset: number,
  before?: number,
  after?: number,
) => invoke<SessionWindow>("read_session_window", { file, offset, before, after });

/**
 * What a session did: files changed, commits landed, branches, fan-outs.
 *
 * Reads the whole transcript, so it is asked for on demand and never on a scan.
 * Cached and incremental in Rust — re-asking costs nothing until the session
 * writes more.
 */
export const sessionRecap = (file: string) =>
  invoke<SessionRecap>("session_recap", { file });

/**
 * What a session has changed on disk, against the commit it started from.
 *
 * Cheap enough to poll while a turn streams: the transcript fold is the same
 * incremental one the recap uses, and the git side is a single
 * `diff --numstat` over the paths that session wrote. The patches themselves
 * are not in here — see `sessionChangePatch`.
 */
export const sessionChanges = (cwd: string, file: string) =>
  invoke<SessionChanges>("session_changes", { cwd, file });

/**
 * One file's patch against the session's baseline.
 *
 * Asked for per open file rather than as one patch for the session: a session
 * that rewrote a lockfile has megabytes of diff nobody is reading, and the pane
 * only ever renders what is expanded.
 */
export const sessionChangePatch = (
  cwd: string,
  base: string,
  path: string,
  untracked = false,
) => invoke<string>("session_change_patch", { cwd, base, path, untracked });

/**
 * Search inside every transcript, not just the metadata a scan holds.
 *
 * Sweeps ~300 MB across the corpus, so it belongs on an explicit user action
 * rather than on a keystroke. `anyTerm` ORs the terms instead of ANDing them.
 */
export const searchSessions = (query: string, anyTerm = false, limit?: number) =>
  invoke<SessionHit[]>("search_sessions", { query, anyTerm, limit });

/**
 * Ask which sessions answer a question, read as a whole rather than as words.
 *
 * Retrieval is local (BM25 over a cached digest of every transcript); Haiku
 * then ranks the few dozen best candidates against the question and says why
 * each fits. See `src-tauri/src/ask.rs`. Seconds, and a model call, so it sits
 * behind Enter and never behind a keystroke.
 */
export const askSessions = (question: string) =>
  invoke<AskAnswer>("ask_sessions", { question });

export const onSessionsChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("sessions://changed", handler);

/**
 * A session's status changed, as the first scan to notice saw it.
 *
 * Delivered to one window only — Rust picks the one running the session, else
 * the focused one —
 * so two windows do not raise two notifications for one event. See
 * `src-tauri/src/alerts.rs`.
 */
export const onSessionTransition = (
  handler: (transition: SessionTransition) => void,
): Promise<UnlistenFn> =>
  // This window's listener: Rust sends each transition to one window, and a
  // global `listen` would hear the ones meant for the others.
  getCurrentWebviewWindow().listen<SessionTransition>("sessions://transition", (e) =>
    handler(e.payload),
  );

/** Raise a desktop notification. Policy lives in `src/lib/alerts.ts`. */
export const postNotification = (title: string, body: string) =>
  invoke<void>("post_notification", { title, body });

/** Appends a `custom-title` record, which outranks any AI title. */
export const renameSession = (sessionId: string, title: string) =>
  invoke<void>("rename_session", { sessionId, title });

/**
 * Have Haiku name the session again from its prompts, the latest weighted in,
 * and write the name as a `custom-title`. Resolves to the new title.
 */
export const retitleSession = (sessionId: string) =>
  invoke<string>("retitle_session", { sessionId });

/**
 * Subscribe to an event Rust sends to one window: the one that owns the chat or
 * the terminal it is about.
 *
 * Not the global `listen`, which registers for any target and is therefore
 * handed the other windows' events as well. With two windows open, every stream
 * frame and terminal chunk was serialised and evaluated in both.
 */
const listenHere = <T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> =>
  getCurrentWebviewWindow().listen<T>(event, (e) => handler(e.payload));

/* ---------- chat ---------- */

/**
 * Attach to the live chat under `options.chatId`, or spawn one if there is none.
 *
 * Attaching is what a pane remount hits: the child is still there, possibly
 * mid-turn, and reconnecting to it by chat id is what keeps a second writer off
 * the same transcript.
 */
export const claudeStart = (options: StartOptions) =>
  invoke<ChatStatus>("claude_start", { options });
/** Kill and respawn. For the restart control and for applying a new mode. */
export const claudeRestart = (options: StartOptions) =>
  invoke<ChatStatus>("claude_restart", { options });
export const claudeSend = (chatId: string, text: string) =>
  invoke<void>("claude_send", { chatId, text });
export const claudeSendRaw = (chatId: string, frame: unknown) =>
  invoke<void>("claude_send_raw", { chatId, frame });
export const claudeInterrupt = (chatId: string, requestId: string) =>
  invoke<void>("claude_interrupt", { chatId, requestId });
/**
 * Stop watching a chat, leaving the process running.
 *
 * What an unmounting pane calls. A no-op in Rust — children live and die with
 * the window, so there is no detached state to bookkeep — and it stays a no-op
 * so remounting a pane cannot kill a turn that is still streaming. Ending a
 * session for real is `claudeKill`.
 */
export const claudeDetach = (chatId: string) => invoke<void>("claude_detach", { chatId });
/**
 * End a session for real. Only from an explicit user action.
 *
 * `instance` makes the kill a no-op if this spawn has already been replaced.
 */
export const claudeKill = (chatId: string, instance?: number) =>
  invoke<void>("claude_kill", { chatId, instance });
/** Every live chat in the process, each one naming the window that owns it. */
export const claudeStatus = () => invoke<ChatStatus[]>("claude_status");
/**
 * Which window is running this session, or `null` if none is.
 *
 * Asked before opening a session from the rail: a session belongs to the window
 * that raised it, and a click in any other window raises that one instead of
 * putting a second pane on the same process.
 */
export const sessionOwner = (sessionId: string) =>
  invoke<string | null>("session_owner", { sessionId });

export const onClaudeMessage = (
  handler: (event: { chatId: string; instance: number; payload: ClaudeFrame }) => void,
): Promise<UnlistenFn> =>
  listenHere("claude://message", handler);

export const onClaudeStderr = (
  handler: (event: { chatId: string; instance: number; line: string }) => void,
): Promise<UnlistenFn> =>
  listenHere("claude://stderr", handler);

/** One line of the CLI's `--debug-file`, tailed by Rust. Only flows when the
    chat was spawned with `debug: true`. */
export const onClaudeDebug = (
  handler: (event: { chatId: string; instance: number; line: string }) => void,
): Promise<UnlistenFn> =>
  listenHere("claude://debug", handler);

/**
 * What is actually executing under the CLI right now, from the Rust /proc
 * probe. `command: null` means the tool subprocess has finished. `output` is
 * the file its stdout goes to, when that is a file (Linux only).
 */
export interface ToolActivityEvent {
  chatId: string;
  instance: number;
  command: string | null;
  /** The file that output is going to, for `toolOutputTail`. */
  output: string | null;
  /**
   * Every process the turn started that is still running, newest first. Past
   * the cap the oldest are kept, as the roots of the pane's tree.
   */
  processes?: ProbeProcess[];
}

/** The end of a command's output file, as the follow view polls it. */
export interface OutputTail {
  text: string;
  bytes: number;
  mtimeMs: number;
}

/**
 * Last `lines` lines of a running command's output. Only paths the probe
 * reported, or the CLI's own `tasks/<id>.output` files, are served. Null once
 * the file is gone.
 */
export const toolOutputTail = (path: string, lines: number) =>
  invoke<OutputTail | null>("tool_output_tail", { path, lines });

/** Installed plugins, as `claude plugin list --json` prints them from `cwd`. */
export const pluginList = (cwd: string | null) =>
  invoke<InstalledPlugin[]>("plugin_list", { cwd, available: false });

/** Installed plugins and every marketplace's catalog. Slow: it reads them all. */
export const pluginCatalog = (cwd: string | null) =>
  invoke<{ installed: InstalledPlugin[]; available: AvailablePlugin[] }>("plugin_list", {
    cwd,
    available: true,
  });

export const pluginMarketplaces = (cwd: string | null) =>
  invoke<Marketplace[]>("plugin_marketplaces", { cwd });

/**
 * One `claude plugin` action. `acceptCommand` is the fingerprint of a
 * marketplace-declared command a person has just approved.
 */
export const pluginAction = (
  action: PluginAction,
  target: string,
  options: { scope?: PluginScope; cwd?: string | null; acceptCommand?: string } = {},
) =>
  invoke<PluginRun>("plugin_action", {
    action,
    target,
    scope: options.scope ?? null,
    cwd: options.cwd ?? null,
    acceptCommand: options.acceptCommand ?? null,
  });

export const onClaudeToolActivity = (
  handler: (event: ToolActivityEvent) => void,
): Promise<UnlistenFn> =>
  listenHere("claude://tool-activity", handler);

export const onClaudeExit = (
  handler: (event: { chatId: string; instance: number; code: number | null }) => void,
): Promise<UnlistenFn> =>
  listenHere("claude://exit", handler);

/* ---------- terminal ---------- */

/** `session` is the Claude session a session tab's terminal runs, if any. */
export const ptyOpen = (id: string, cwd: string, cols: number, rows: number, session?: string) =>
  invoke<TerminalInfo>("pty_open", { id, cwd, cols, rows, session });
export const ptyWrite = (id: string, data: string) => invoke<void>("pty_write", { id, data });
export const ptyResize = (id: string, cols: number, rows: number) =>
  invoke<void>("pty_resize", { id, cols, rows });
/** `instance` makes the close a no-op if this terminal has already been replaced. */
export const ptyClose = (id: string, instance?: number) =>
  invoke<void>("pty_close", { id, instance });
export const ptyList = () => invoke<TerminalInfo[]>("pty_list");

export const onPtyData = (
  handler: (event: { id: string; instance: number; data: string }) => void,
): Promise<UnlistenFn> =>
  listenHere("pty://data", handler);

export const onPtyExit = (
  handler: (event: { id: string; instance: number }) => void,
): Promise<UnlistenFn> =>
  listenHere("pty://exit", handler);

/* ---------- files ---------- */

export const listDir = (
  path: string,
  respectGitignore = true,
  showHidden = true,
) => invoke<DirEntryInfo[]>("list_dir", { path, respectGitignore, showHidden });

/**
 * Watch exactly these directories, one level each, for this window's tree.
 * An empty list stops the watcher. See `src-tauri/src/treewatch.rs`.
 */
export const watchTree = (dirs: string[]) => invoke<void>("watch_tree", { dirs });

/**
 * Directories whose listing may have changed under the tree. Listened on this
 * window only: Rust sends each window the dirs its own tree is watching.
 */
export const onTreeChanged = (handler: (dirs: string[]) => void): Promise<UnlistenFn> =>
  getCurrentWebviewWindow().listen<string[]>("tree://changed", (e) => handler(e.payload));

export const discoverRepos = (root: string) => invoke<RepoInfo[]>("discover_repos", { root });
export const searchFiles = (root: string, query: string, limit?: number) =>
  invoke<DirEntryInfo[]>("search_files", { root, query, limit });
/** Every file in the repo git does not ignore, relative to `root`. Capped. */
export const listFiles = (root: string) => invoke<string[]>("list_files", { root });
export const readTextFile = (path: string, maxBytes?: number) =>
  invoke<string>("read_text_file", { path, maxBytes });

/**
 * Read a file together with its mtime — what the editor opens through.
 *
 * The mtime has to come from the same stat as the bytes, or a rewrite landing
 * between two calls would go unnoticed and `writeTextFile` would happily
 * overwrite it.
 */
export const readTextFileMeta = (path: string, maxBytes?: number) =>
  invoke<FileText>("read_text_file_meta", { path, maxBytes });

/** The same, or null when the file still has the mtime it was last read at. */
export const readTextFileSince = (path: string, knownMs: number) =>
  invoke<FileText | null>("read_text_file_since", { path, knownMs });

/**
 * Read a file's leading bytes, for the preview `readTextFileMeta` refuses.
 *
 * Truncates instead of refusing where the text reader errors out: the first
 * page of a file is worth a hex dump whatever its size, and the result says
 * whether there was more.
 */
export const readFileBytes = (path: string, maxBytes?: number) =>
  invoke<FileBytes>("read_file_bytes", { path, maxBytes });

/** What each absolute path is on disk, in order; null for missing or special. */
export const statPaths = (paths: string[]) =>
  invoke<("file" | "dir" | null)[]>("stat_paths", { paths });

/**
 * Hand a file to the desktop's default application.
 *
 * Not the opener plugin's own command: that one is gated by a path scope in the
 * capability file, and the scope covering every repo on the machine would be no
 * scope at all. Resolves to `false` when the platform had no handler, so a
 * button can say so rather than look like it worked.
 */
export const openInDefaultApp = (path: string) =>
  invoke<null>("open_in_default_app", { path }).then(
    () => true,
    () => false,
  );

/**
 * Save text over an existing file, resolving to the new mtime.
 *
 * `expectedModifiedMs` is optimistic locking: the save is refused if the file
 * changed since it was read, which is the common case once claude is editing
 * the same tree. Pass `undefined` to overwrite regardless.
 */
export const writeTextFile = (path: string, content: string, expectedModifiedMs?: number) =>
  invoke<number>("write_text_file", { path, content, expectedModifiedMs });

/**
 * Reformat a buffer with whatever formatter the repo the file lives in uses.
 *
 * Text in, text out: the draft never touches disk on the way, so an unsaved
 * buffer can be formatted and the mtime `writeTextFile` checks stays the one the
 * file was read at. Rejects when nothing is installed for the file's type, which
 * is a note for the status line rather than a failure.
 */
export const formatText = (path: string, text: string) =>
  invoke<Formatted>("format_text", { path, text });
export const homeDir = () => invoke<string | null>("home_dir");

/* ---------- mutating the tree ---------- */

/**
 * Create an empty file. Missing parent directories are made on the way.
 *
 * Rejects with "already exists" rather than truncating whatever is there, so a
 * name typed over an existing file cannot silently empty it.
 */
export const createFile = (path: string) => invoke<null>("create_file", { path });

/** Create a directory, parents included. Rejects if the leaf name is taken. */
export const createDir = (path: string) => invoke<null>("create_dir", { path });

/**
 * Rename or move an entry.
 *
 * One command for both because they are one syscall: a rename that changes the
 * parent *is* a move. Rejects rather than overwriting the target, and falls
 * back to copy-and-remove when the two paths are on different filesystems.
 */
export const renamePath = (from: string, to: string) =>
  invoke<null>("rename_path", { from, to });

/** Delete an entry, recursively for a directory. Permanent: no trash, no undo. */
export const deletePath = (path: string) => invoke<null>("delete_path", { path });

/** Copy an entry to a named target. Rejects if the target is taken. */
export const copyPath = (from: string, to: string) => invoke<null>("copy_path", { from, to });

/**
 * Copy an entry beside itself, resolving to the path that was made.
 *
 * The free name is picked on the Rust side: picking it means testing what
 * exists, and a caller that tests and then copies can lose that race.
 */
export const duplicatePath = (path: string) => invoke<string>("duplicate_path", { path });

/* ---------- find and replace ---------- */

/**
 * Sweep every file under `root` for `query`, matching line by line.
 *
 * Walks the same tree the Explorer shows and reads through the same guards the
 * editor opens through, so what a find can reach is what you could have opened
 * by hand. Bounded in Rust — a per-file cap, a global match cap, a file-size
 * ceiling — because the pane is blocked on the answer; `truncated` says when the
 * results are a prefix rather than the whole truth.
 */
export const searchText = (root: string, query: string, options: SearchOptions) =>
  invoke<SearchOutcome>("search_text", { root, query, options });

/**
 * Rewrite the given files, replacing the matches they still carry spans for.
 *
 * `query` and `options` ride along so Rust can re-run the same matcher and prove
 * each span is still a match before touching it, and each target's `modifiedMs`
 * is the same optimistic lock `writeTextFile` uses — a file claude rewrote since
 * the search is refused rather than clobbered. One refusal does not stop the
 * others: the outcome reports per file.
 */
export const replaceMatches = (
  query: string,
  options: SearchOptions,
  replacement: string,
  targets: { path: string; modifiedMs?: number; spans?: [number, number][] }[],
) => invoke<ReplaceOutcome>("replace_matches", { query, options, replacement, targets });

/* ---------- git ---------- */

export const gitLog = (
  cwd: string,
  limit?: number,
  skip?: number,
  allBranches = true,
  filter?: LogFilter,
) => invoke<Commit[]>("git_log", { cwd, limit, skip, allBranches, filter });
export const gitStatus = (cwd: string) => invoke<RepoStatus>("git_status", { cwd });
/**
 * Branch and upstream counts without the worktree scan a status does.
 *
 * Same shape as `gitStatus`, minus `files`, for the callers that only want the
 * branch header — which is the poll in the status bar, so the cost matters.
 */
export const gitTracking = (cwd: string) => invoke<RepoStatus>("git_tracking", { cwd });
/**
 * Whether anything is uncommitted, for the `*` beside the branch.
 *
 * Skips the untracked-file walk, so a repo whose only change is a new file
 * reads as clean — see the Rust side for why the marker takes that trade.
 */
export const gitDirty = (cwd: string) => invoke<boolean>("git_dirty", { cwd });
export const gitShow = (cwd: string, sha: string) => invoke<string>("git_show", { cwd, sha });
/**
 * One file's patch out of one commit.
 *
 * The history pane asks for this rather than slicing `gitShow`'s output: a
 * commit that touches forty files is a megabyte of patch to read one hunk from,
 * and the slicing would have to re-parse what git already knows.
 */
export const gitShowFile = (cwd: string, sha: string, path: string) =>
  invoke<string>("git_show_file", { cwd, sha, path });
/** Message, committer and changed-file list for one commit. */
export const gitCommitDetail = (cwd: string, sha: string) =>
  invoke<CommitDetail>("git_commit_detail", { cwd, sha });
/**
 * Net change per file across a range, for a pull review: each file once, with
 * its final counts, however many of the commits touched it.
 */
export const gitRangeFiles = (cwd: string, range: LogRange) =>
  invoke<CommitFile[]>("git_range_files", { cwd, range });
/** One file's net patch across a range. `originalPath` keeps a rename a rename. */
export const gitRangeFile = (
  cwd: string,
  range: LogRange,
  path: string,
  originalPath: string | null,
) => invoke<string>("git_range_file", { cwd, range, path, originalPath });
export const gitDiffFile = (cwd: string, path: string, staged = false) =>
  invoke<string>("git_diff_file", { cwd, path, staged });
export const gitBranches = (cwd: string) => invoke<string[]>("git_branches", { cwd });
export const gitRoot = (cwd: string) => invoke<string | null>("git_root", { cwd });
/**
 * Who last touched each line of a file, for the editor's blame column.
 *
 * Takes the file's own path and no repo: an open editor knows the former and
 * nothing about the latter, and git resolves the repo from the file's directory.
 * Rejects a path git has no history for — an untracked file — with git's words.
 */
export const gitBlame = (path: string) => invoke<Blame>("git_blame", { path });
/** The file as the index has it, or null when there is nothing to compare with. */
export const gitBaseText = (path: string) => invoke<string | null>("git_base_text", { path });

export const gitStage = (cwd: string, paths: string[]) =>
  invoke<void>("git_stage", { cwd, paths });
export const gitUnstage = (cwd: string, paths: string[]) =>
  invoke<void>("git_unstage", { cwd, paths });
export const gitCommit = (cwd: string, message: string, amend = false) =>
  invoke<string>("git_commit", { cwd, message, amend });

/**
 * Irreversible: drops worktree edits to `tracked` and deletes `untracked`.
 * Only ever called behind a confirmation in the pane.
 */
export const gitDiscard = (cwd: string, tracked: string[], untracked: string[]) =>
  invoke<void>("git_discard", { cwd, tracked, untracked });

/* Network commands. Each resolves to git's own combined output, which the pane
   shows verbatim — a push rejection reads better in git's words than in ours. */
export const gitFetch = (cwd: string, remote?: string) =>
  invoke<string>("git_fetch", { cwd, remote });
/**
 * Fast-forward only unless `rebase` is set, so no implicit merge commit.
 *
 * Resolves to git's output *and* the commits HEAD moved over, which is what
 * lets a pull be reviewed rather than just reported.
 */
export const gitPull = (cwd: string, rebase = false) =>
  invoke<PullOutcome>("git_pull", { cwd, rebase });
export const gitPush = (cwd: string, setUpstream = false) =>
  invoke<string>("git_push", { cwd, setUpstream });

export const gitBranchList = (cwd: string) => invoke<BranchList>("git_branch_list", { cwd });
export const gitCheckout = (cwd: string, branch: string) =>
  invoke<string>("git_checkout", { cwd, branch });
export const gitCreateBranch = (cwd: string, name: string) =>
  invoke<string>("git_create_branch", { cwd, name });
export const gitMerge = (cwd: string, branch: string) =>
  invoke<string>("git_merge", { cwd, branch });

/* ---------- windows ---------- */

/**
 * Open a second workbench window onto this same process.
 *
 * Resolves to the new window's label. Rust picks it, because the label decides
 * which stored layout the window comes back with and only Rust can see which
 * ones are already taken. With `repo`, the new window starts on that repo
 * instead of the one its label last had.
 */
export const openWindow = (repo?: string) => invoke<string>("open_window", { repo });

/**
 * Raise the window with this label.
 *
 * What a click on another window's session does: the work is already open over
 * there, so the answer to "show me it" is that window, not a second pane onto
 * its process.
 */
export const focusWindow = (label: string) => invoke<void>("focus_window", { label });

/* ---------- dashboard statistics ---------- */

/**
 * Corpus-wide tokens, cost, tools and MCP calls across every transcript.
 *
 * The first call reads every transcript on the machine; later calls resume from
 * a byte offset per file, so refreshing on a watcher event is cheap.
 */
export const statsSummary = () => invoke<StatsSummary>("stats_summary");

/* ---------- updates ---------- */

/**
 * The project's latest published release, or the one a tag names.
 *
 * `null` rather than an error when there is nothing published: the releases here
 * start as drafts, and `/releases/latest` does not see a draft. Goes through
 * Rust because the webview's CSP has no route to api.github.com, and because
 * that keeps the one outbound request this feature makes in a file that says so.
 */
export const fetchRelease = (tag?: string) =>
  invoke<Release | null>("fetch_release", { tag: tag ?? null });

/* ---------- usage ---------- */

/**
 * Reads the local OAuth token and calls Anthropic's usage endpoint. Opt-in.
 *
 * A token that has lapsed is renewed first, by the CLI, so this can take a
 * second longer after a switch. Rejects with `{ message, signIn, retryMs }`;
 * read it with `usageFaultOf`.
 */
export const fetchUsage = () => invoke<ClaudeUsage>("fetch_usage");

/* ---------- accounts ---------- */

/** Every account on disk, and which one new sessions and the readers use. */
export const accountList = () => invoke<Accounts>("account_list");

/**
 * Switch the account. Applies to sessions started from here on, the usage
 * window and the dashboard; children already running keep theirs.
 */
export const accountSet = (name: string) => invoke<Accounts>("account_set", { name });

/**
 * Create an account under `~/.claude-accounts`, in the directory `name`. It
 * starts signed out. `label` is what it is called when that is not the
 * directory's name, and is refused before anything is made if another account
 * answers to it.
 */
export const accountAdd = (name: string, label: string | null = null) =>
  invoke<Accounts>("account_add", { name, label });

/**
 * Call an account `label` on screen, or take its label off with a blank one.
 * The directory keeps its name; refused when another account answers to it.
 */
export const accountRename = (name: string, label: string) =>
  invoke<Accounts>("account_rename", { name, label });

/** Delete an account's directory. Refused for `main` and the one in use. */
export const accountRemove = (name: string) => invoke<Accounts>("account_remove", { name });

/** Run `claude auth login` under that account; output arrives on `onAccountLogin`. */
export const accountLogin = (name: string) => invoke<void>("account_login", { name });

export const accountLoginCancel = (name: string) => invoke<void>("account_login_cancel", { name });

export interface AccountLoginEvent {
  name: string;
  line: string | null;
  /** Set once, on the last event: whether the login exited cleanly. */
  done: boolean | null;
}

export const onAccountLogin = (handler: (event: AccountLoginEvent) => void): Promise<UnlistenFn> =>
  listen<AccountLoginEvent>("account://login", (event) => handler(event.payload));

/** An account was called something else; only the lists of names reload. */
export const onAccountLabels = (handler: () => void): Promise<UnlistenFn> =>
  listen<string>("account://labels", () => handler());

/** The account changed, in this window or another; readers refetch. */
export const onAccountChanged = (handler: (name: string) => void): Promise<UnlistenFn> =>
  listen<string>("account://changed", (event) => handler(event.payload));

/* ---------- tool permissions ---------- */

export const permissionRespond = (
  id: string,
  behavior: "allow" | "deny",
  options?: { message?: string; updatedInput?: unknown },
) =>
  invoke<void>("permission_respond", {
    decision: {
      id,
      behavior,
      message: options?.message ?? null,
      updatedInput: options?.updatedInput ?? null,
    },
  });

export const onPermissionRequest = (
  handler: (request: PermissionRequest) => void,
): Promise<UnlistenFn> =>
  // This window's listener, not the global one: Rust sends an ask only to the
  // window running its chat, and a global `listen` hears every window's.
  getCurrentWebviewWindow().listen<PermissionRequest>("permission://request", (e) =>
    handler(e.payload),
  );

/* ---------- session control ---------- */

/**
 * A session calling one of mangouste's MCP tools. Scoped to this window: the
 * backend sends each call to one window only (see `isControlWindow`), and a
 * global `listen` would hear calls sent to every other window as well.
 */
export const onControlRequest = (
  handler: (request: ControlRequest) => void,
): Promise<UnlistenFn> =>
  getCurrentWebviewWindow().listen<ControlRequest>("control://request", (e) =>
    handler(e.payload),
  );

/**
 * Whether this window runs the prompt schedule and takes control calls: `main`
 * while it is open, the lowest-numbered window left once it is not.
 */
export const isControlWindow = () => invoke<boolean>("is_control_window");

/** Enter this window into that election. Only once its control listener is up. */
export const claimControl = () => invoke<void>("claim_control");

/** Answer a control call: a result on success, a sentence for the model on failure. */
export const controlRespond = (
  id: string,
  outcome: { ok: true; result: unknown } | { ok: false; error: string },
) =>
  invoke<void>("control_respond", {
    reply: outcome.ok
      ? { id, ok: true, result: outcome.result ?? null, error: null }
      : { id, ok: false, result: null, error: outcome.error },
  });

/** An ask the CLI stopped waiting on (timed out, or typed over), by request id. */
export const onPermissionWithdrawn = (handler: (id: string) => void): Promise<UnlistenFn> =>
  listen<string>("permission://withdrawn", (e) => handler(e.payload));
