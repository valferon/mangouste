/** Mirrors the `#[derive(Serialize)]` structs in `src-tauri/src`. */

/// Mirrors `classify` in `src-tauri/src/sessions.rs`.
///
/// active        — a turn is in flight (or agents/queued prompts still working)
/// awaiting      — stopped to ask you something; blocked until you reply
/// pendingReview — ended cleanly, but you have not looked at it since
/// finished      — ended cleanly and you have seen it
/// interrupted   — went quiet mid-turn: ESC, dead window, or an API error
/// idle          — nothing for over a day, and none of the above
///
/// `awaiting` and `interrupted` outrank `idle`: an unanswered question and a
/// cut-off turn do not expire on a clock, and `idle` rows are hidden by default.
///
/// `pendingReview` never comes off the wire: Rust reports `finished` and the
/// seen-store overlay in `sessionStore.ts` rewrites it, exactly as the extension
/// does. Everything else is decided in `classify`.
export type SessionStatus =
  | "active"
  | "awaiting"
  | "pendingReview"
  | "finished"
  | "interrupted"
  | "idle";

/**
 * One subagent whose sidechain log is being written right now.
 *
 * Read from the log files, not from the parent transcript: a mid-flight fan-out
 * is precisely when the parent has written nothing, and Workflow-tool agents
 * have no per-agent `tool_use` there at all.
 */
export interface RunningAgent {
  id: string;
  agentType: string;
  description: string;
  filePath: string;
  mtimeMs: number;
}

/**
 * A backgrounded Bash command the transcript never saw finish.
 *
 * The turn that launches one ends cleanly straight away, so without these a
 * session with a build still running read as `finished`.
 */
export interface BackgroundTask {
  id: string;
  /** The Bash call's own description, falling back to the command line. */
  label: string | null;
  outputPath: string;
  /** mtime of the output file: the only evidence of progress there is. */
  mtimeMs: number;
}

/** A Workflow-tool run with agents writing right now. */
export interface RunningWorkflow {
  runId: string;
  name: string | null;
  status: string | null;
  phase: string | null;
  agentCount: number | null;
  newestMtimeMs: number;
  agents: RunningAgent[];
  jsonPath: string | null;
}

export interface SessionMeta {
  id: string;
  file: string;
  projectDir: string;
  cwd: string | null;
  gitBranch: string | null;
  title: string | null;
  lastPrompt: string | null;
  model: string | null;
  version: string | null;
  modifiedMs: number;
  /**
   * Conversational watermark, which is what the read/unread overlay keys on —
   * opening a session rewrites its log without adding conversation.
   */
  lastActivityMs: number;
  sizeBytes: number;
  status: SessionStatus;
  messageCount: number;
  /** False when the transcript was larger than the sampled tail, so the count is a floor. */
  messageCountExact: boolean;
  /** Agent-tool subagents writing within the active window, newest first. */
  runningAgents: RunningAgent[];
  /** Workflow-tool runs with agents writing within the active window. */
  runningWorkflows: RunningWorkflow[];
  /** Backgrounded commands still running, newest launch last. */
  backgroundTasks: BackgroundTask[];
}

export interface ProjectGroup {
  dirName: string;
  cwd: string;
  label: string;
  sessions: SessionMeta[];
}

/**
 * One session crossing from one status to another, as the scan saw it.
 *
 * Mirrors `Transition` in `src-tauri/src/alerts.rs`. `from` and `to` are the
 * statuses Rust computes, so `pendingReview` never appears in either — it is an
 * overlay this side applies afterwards, and the transition that stands behind
 * it is the one into `finished`.
 */
export interface SessionTransition {
  sessionId: string;
  file: string;
  cwd: string;
  title: string | null;
  from: SessionStatus;
  to: SessionStatus;
}

/**
 * One transcript that matched a content search, with the evidence for it.
 *
 * Mirrors `SessionHit` in `src-tauri/src/sessions.rs`. The sidebar joins these
 * to scanned sessions by `id`, so a hit in a transcript the scan skipped (the
 * title-generator scratch group) simply does not surface.
 */
export interface SessionHit {
  id: string;
  file: string;
  dirName: string;
  /** Conversational records that contained at least one term. */
  matchCount: number;
  /** Every distinct match found, first few only, oldest first. */
  snippets: SnippetHit[];
}

/**
 * One session Haiku picked as an answer to a question. Mirrors `AskHit` in
 * `src-tauri/src/ask.rs`; joined to scanned rows by `id`, like `SessionHit`.
 */
export interface AskHit {
  id: string;
  file: string;
  /** Haiku's line on why this session answers the question. */
  reason: string;
}

/** Mirrors `AskAnswer` in `src-tauri/src/ask.rs`. */
export interface AskAnswer {
  /** Best first. */
  hits: AskHit[];
  /** Sessions Haiku was shown, out of `indexed`. */
  considered: number;
  indexed: number;
  /** Extra words retrieval looked for, proposed by Haiku. */
  expanded: string[];
}

/**
 * One matching record, and where in the transcript to find it again.
 *
 * `offset` is what makes a hit navigable rather than merely informative: it is
 * the byte offset of the record's line, which `readSessionWindow` turns back
 * into the conversation around it.
 */
export interface SnippetHit {
  offset: number;
  /** `user` | `assistant` — who said it. */
  role: string;
  /** The matching text, windowed around the first term. */
  text: string;
}

/**
 * A slice of a transcript around one record. Mirrors `SessionWindow` in
 * `src-tauri/src/sessions.rs`.
 */
export interface SessionWindow {
  entries: ClaudeFrame[];
  /** Index into `entries` of the anchored record, or `entries.length`. */
  anchor: number;
  /** Nothing earlier exists, so there is nothing left to load above. */
  atStart: boolean;
  /** This window already reaches the live tail. */
  atEnd: boolean;
}

/* ---------- session recap ---------- */

/**
 * What one session actually did. Mirrors `SessionRecap` in
 * `src-tauri/src/recap.rs`, which mines it from the transcript's tool calls.
 */
export interface SessionRecap {
  file: string;
  /** The first thing that was asked — the session's statement of intent. */
  firstPrompt: string | null;
  /** The last thing that was asked — where it was left off. */
  lastPrompt: string | null;
  prompts: number;
  files: RecapFile[];
  /** Distinct files changed, before the display cap `files` was cut to. */
  fileCount: number;
  /** Newest last, and the tail of the list when there were more than the cap. */
  commits: RecapCommit[];
  commitCount: number;
  /** Branches the session ran on, in the order it first saw them. */
  branches: string[];
  tools: NameCount[];
  toolCalls: number;
  agents: RecapAgent[];
  /** Subagent calls in total, which is more than `agents.length`. */
  agentCount: number;
  /** Bytes folded on this call. Zero means the cache answered unchanged. */
  bytesRead: number;
  scanMs: number;
  /** The transcript was longer than the scan cap, so this is a prefix of it. */
  truncated: boolean;
}

export interface RecapFile {
  path: string;
  changes: number;
  /** A `Write` landed on it, so the session may have created it outright. */
  written: boolean;
}

export interface RecapCommit {
  sha: string;
  /** What git printed in the brackets: a branch name, or `detached HEAD`. */
  branch: string;
  subject: string;
}

/* ---------- session changes ---------- */

/**
 * What a session has changed on disk, against where it started. Mirrors
 * `SessionChanges` in `src-tauri/src/changes.rs`.
 *
 * Read from git rather than from the transcript's `Edit` calls, because the two
 * answer different questions: the transcript says what the model asked for, one
 * attempt at a time, and git says what the code says now — including the changes
 * a `Bash` call, a formatter or a codegen step made, which no `Edit` card can
 * show.
 */
export interface SessionChanges {
  /** The commit the diff is taken against. */
  base: string;
  /** How that baseline was chosen, for the header to print. */
  baseLabel: string;
  files: ChangedFile[];
  /** Files before the display cap `files` was cut to. */
  fileCount: number;
  additions: number;
  deletions: number;
  /**
   * Paths the session wrote that git now reports as unchanged — reverted, or
   * written back to what they already said. Worth printing: "it edited nine
   * files and six of them are back where they started" is a real answer.
   */
  unchanged: number;
  /** When the newest turn began, for the "this turn" scope. Zero before the
   * first prompt. */
  turnStartMs: number;
}

export interface ChangedFile {
  /** Repo-relative, as the patch headers and the status porcelain spell it. */
  path: string;
  /** Null for a binary file, which git counts as `-` rather than as 0. */
  additions: number | null;
  deletions: number | null;
  /** Git has never seen it, so its patch comes from `--no-index`. */
  untracked: boolean;
  /**
   * When the session last wrote it, from the transcript. Zero when git found
   * the change but no write tool named the path — a `Bash` heredoc, a formatter
   * — in which case nothing can date it.
   */
  lastTouchMs: number;
  /** Write-tool calls the session made on it. Zero for the same reason. */
  touches: number;
  /**
   * The file on disk as it was when it was listed, which is what tells two
   * rewrites with the same line counts apart. Both zero once it is deleted.
   */
  mtimeMs: number;
  size: number;
}

export interface RecapAgent {
  agentType: string;
  description: string;
  count: number;
}

export interface DirEntryInfo {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedMs: number;
  /** Matched by a gitignore rule; the tree lists these dimmed. */
  ignored: boolean;
}

/** A file's text plus the mtime it was read at, from `read_text_file_meta`. */
export interface FileText {
  content: string;
  modifiedMs: number;
  /** Not UTF-8: `content` shows U+FFFD in its place, so it opens read-only. */
  lossy: boolean;
}

/** A file's leading bytes, base64, from `read_file_bytes`. */
export interface FileBytes {
  /** Base64 of what was read, which is `size` bytes unless `truncated`. */
  data: string;
  /** Size on disk, which is what the bar reports. */
  size: number;
  /** Whether the file runs past what `data` holds. */
  truncated: boolean;
}

/**
 * What the Find & Replace view asked for. Mirrors `SearchOptions` in
 * `src-tauri/src/search.rs`, where every field also defaults.
 */
export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Read the query as a regex — and `$1` in the replacement as a capture. */
  regex: boolean;
  /** Comma-separated gitignore-style globs. Non-empty means "only these". */
  include: string;
  exclude: string;
  respectGitignore?: boolean;
  showHidden?: boolean;
  maxMatches?: number;
}

/**
 * One match, with its line pre-split around it.
 *
 * Rust does the splitting because the offsets it matched at are UTF-8 and a JS
 * string is UTF-16: `before`/`matched`/`after` are the only form of a highlight
 * that cannot be off by a byte. `start`/`end` are opaque here — they are the
 * match's identity, handed straight back to `replaceMatches`.
 */
export interface SearchMatch {
  /** 1-based, as the editor's gutter counts. */
  line: number;
  /** 1-based character column, for placing the caret when the file opens. */
  column: number;
  /** 1-based character column just past the match, on the same line. */
  endColumn: number;
  start: number;
  end: number;
  before: string;
  matched: string;
  after: string;
}

export interface FileHit {
  path: string;
  /** `path` as written from inside the searched root — what the pane shows. */
  relative: string;
  /** The mtime the matches were read at, handed back so a replace can be refused. */
  modifiedMs: number;
  matches: SearchMatch[];
  /** This file had more matches than the per-file cap. */
  truncated: boolean;
}

export interface SearchOutcome {
  files: FileHit[];
  totalMatches: number;
  /** The sweep hit its cap, so the results are a prefix of the truth. */
  truncated: boolean;
}

/** Per-file outcome of a replace. A refused file does not stop the others. */
export interface ReplaceResult {
  path: string;
  replaced: number;
  error: string | null;
}

export interface ReplaceOutcome {
  files: ReplaceResult[];
  replaced: number;
  failed: number;
}

/** What a formatter made of a buffer, and which one it was. */
export interface Formatted {
  text: string;
  /** `prettier`, `rustfmt` — named in the editor's status line. */
  formatter: string;
  /** False when the buffer was already formatted, which is worth saying. */
  changed: boolean;
}

export interface RepoInfo {
  name: string;
  path: string;
  isGit: boolean;
  /** `path` with symlinks resolved: the form git reports a toplevel in. */
  physical: string;
}

export interface Commit {
  sha: string;
  shortSha: string;
  author: string;
  authorEmail: string;
  timestamp: number;
  parents: string[];
  refs: string[];
  subject: string;
}

/** One changed file inside a commit, as `gitCommitDetail` reports it. */
export interface CommitFile {
  /** Raw git status letter: `M`, `A`, `D`, `R096`, … */
  status: string;
  /** Post-image path — the one to ask `gitShowFile` for. */
  path: string;
  /** Pre-image path, present only for a rename or a copy. */
  originalPath: string | null;
  /** Null for a binary file, which git counts as `-` and not as zero. */
  additions: number | null;
  deletions: number | null;
}

/** Everything the history pane shows on the right for one selected commit. */
export interface CommitDetail {
  commit: Commit;
  /** The message below the subject line, trailing blank lines trimmed. */
  body: string;
  committer: string;
  committerEmail: string;
  commitTimestamp: number;
  files: CommitFile[];
}

/**
 * What a history query is narrowed to. Blank fields are not filters: the pane
 * sends whatever is in its boxes, and the Rust side treats empty as absent.
 */
export interface LogFilter {
  author?: string;
  text?: string;
  path?: string;
  branch?: string;
  /** Narrow the walk to one range, e.g. the commits a pull brought in. */
  range?: LogRange;
}

/** `from..to`: reachable from `to`, not from `from`. Both are revisions. */
export interface LogRange {
  from: string;
  to: string;
}

/** What a pull did, so the commits it took on can be read rather than guessed. */
export interface PullOutcome {
  /** git's own combined output. */
  output: string;
  /** HEAD either side of the pull; null on a repo with no commits. */
  before: string | null;
  after: string | null;
  /** The commits between the two, newest first. Empty when already up to date. */
  commits: Commit[];
}

export interface FileStatus {
  code: string;
  path: string;
  originalPath: string | null;
  staged: boolean;
  unstaged: boolean;
}

export interface RepoStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /**
   * The commit HEAD is at, which moves when nothing else here does. Null before
   * the first commit, and only `git_tracking` fills it in.
   */
  head: string | null;
  files: FileStatus[];
}

export interface BlameCommit {
  sha: string;
  /** First 8 characters of `sha`, which is what the column shows. */
  shortSha: string;
  author: string;
  authorEmail: string;
  /** Author time, in seconds — git's own unit for it. */
  timestamp: number;
  summary: string;
}

/**
 * One file's blame: a commit table plus an index into it per line.
 *
 * Indices rather than a sha per line, for the reason the Rust side gives — a
 * long file blames to a handful of commits, and a 40-character sha on every
 * line would dwarf the file itself.
 */
export interface Blame {
  commits: BlameCommit[];
  /** One index per line of the file on disk, in order. */
  lines: number[];
}

export interface BranchList {
  current: string | null;
  local: string[];
  /** Remote-tracking branches, remote prefix kept (`origin/main`). */
  remote: string[];
  /**
   * Branches out in another worktree, by listed name, to that worktree's path.
   * Badged in the picker; switching to one still goes through.
   */
  worktrees: Record<string, string>;
}

export interface ChatStatus {
  chatId: string;
  /** The account the process was spawned under; empty from an older backend. */
  account?: string;
  /** Monotonic spawn id, used to discard events from a superseded process. */
  instance: number;
  /** Label of the window that owns this chat: `main`, or `window-2` and up. */
  owner: string;
  cwd: string;
  sessionId: string | null;
  pid: number | null;
  alive: boolean;
  /**
   * A turn is in flight.
   *
   * Tracked in Rust, so a pane that attaches to a chat already mid-turn knows to
   * show "working…" for a turn it never watched start.
   */
  running: boolean;
  /** True when `claudeStart` found a live process and attached to it. */
  attached: boolean;
  /** Mode the live process was actually spawned with. */
  permissionMode: string | null;
  /** Tool prompts raised while nothing was attached to this chat. */
  pendingPermissions: PermissionRequest[];
}

export interface StartOptions {
  chatId: string;
  cwd: string;
  resume?: string | null;
  model?: string | null;
  permissionMode?: string | null;
  extraArgs?: string[] | null;
  /** Spawn with `--debug-file` and tail it into `claude://debug` events. */
  debug?: boolean;
}

export interface TerminalInfo {
  id: string;
  /** Monotonic spawn id, used to discard events from a superseded terminal. */
  instance: number;
  cwd: string;
  alive: boolean;
  /** Label of the window that opened it. */
  owner: string;
  /** The Claude session a session tab's terminal runs, if any. */
  sessionId: string | null;
}

/** A single line from a `--output-format stream-json` process. */
export interface ClaudeFrame {
  type: string;
  subtype?: string;
  session_id?: string;
  /**
   * When the record was written, RFC3339, on transcript records only.
   *
   * Live stream-json frames carry no time of their own — the pane stamps their
   * arrival instead — so this is absent for everything that did not come off
   * disk. See `chatTimes.ts`.
   */
  timestamp?: string;
  message?: {
    id?: string;
    role?: string;
    model?: string;
    content?: ContentBlock[] | string;
    stop_reason?: string | null;
    usage?: Record<string, number>;
  };
  event?: Record<string, unknown>;
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  is_error?: boolean;
  [key: string]: unknown;
}

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ThinkingBlock {
  type: "thinking";
  thinking: string;
  /**
   * The API's opaque attestation of this block, and the only stable name it has.
   *
   * Load-bearing here because `thinking` is *not* persisted: every block written
   * to a transcript carries its signature and an empty string, so the text a
   * resumed session shows can only come from what this app kept while the turn
   * was live. The signature is what joins the two.
   */
  signature?: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content?: unknown;
  is_error?: boolean;
}

/** Anything the CLI emits that this build does not model yet. */
export interface UnknownBlock {
  type: string;
  [key: string]: unknown;
}

export type ContentBlock =
  | TextBlock
  | ThinkingBlock
  | ToolUseBlock
  | ToolResultBlock
  | UnknownBlock;

export interface UsageWindow {
  percent: number;
  resetsAt: string | null;
}

export interface ModelWindow {
  model: string;
  percent: number;
  resetsAt: string | null;
}

/** One Claude Code account: a config directory the CLI can be pointed at. */
export interface Account {
  /** `main` (`~/.claude`), or a directory name under `~/.claude-accounts`. */
  name: string;
  dir: string;
  /** The signed-in address from that account's `.claude.json`, if any. */
  email: string | null;
  /** What the person calls it, if they have said. Shown in place of `name`. */
  label: string | null;
}

export interface Accounts {
  accounts: Account[];
  /** The name of the account in effect; always one of `accounts`. */
  current: string;
}

export interface ClaudeUsage {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  sevenDaySonnet: UsageWindow | null;
  sevenDayOpus: UsageWindow | null;
  modelWindows: ModelWindow[];
  extraPercent: number | null;
  fetchedAtMs: number;
}

export interface ClipboardImage {
  mediaType: string;
  /** Base64 PNG, already downscaled to a sane longest edge. */
  data: string;
  width: number;
  height: number;
}

export interface PermissionRequest {
  id: string;
  /**
   * Chat that raised the ask.
   *
   * Null only for a request from a child spawned before chat-scoped prompt
   * configs existed; panes ignore those rather than guessing.
   */
  chatId: string | null;
  toolName: string;
  toolUseId: string | null;
  input: unknown;
}

/* ---------- dashboard statistics ---------- */

/**
 * Token counts and their estimated cost, at every roll-up level.
 *
 * Mirrors `TokenTotals` in `src-tauri/src/stats.rs`. `costUsd` is what these
 * turns would bill at first-party API list prices — a subscription pays a flat
 * fee instead, so read it as a measure of work done, not of money owed.
 */
export interface TokenTotals {
  /** Uncached input, billed at the full input rate. */
  input: number;
  output: number;
  /** Tokens written to the cache, both TTLs. */
  cacheWrite: number;
  /** The 1h-TTL share of `cacheWrite`, which bills at 2x rather than 1.25x. */
  cacheWrite1h: number;
  cacheRead: number;
  /** Thinking tokens, already counted inside `output`. */
  thinking: number;
  total: number;
  /** Deduplicated assistant responses — one per API call. */
  turns: number;
  costUsd: number;
  /** The same turns priced with every cached token billed as plain input. */
  noCacheCostUsd: number;
}

export interface ModelStat {
  model: string;
  tokens: TokenTotals;
}

export interface NameCount {
  name: string;
  count: number;
}

export interface McpStat {
  server: string;
  calls: number;
  /** Still configured in `~/.claude.json`, globally or for some project. */
  configured: boolean;
  tools: NameCount[];
}

export interface DayStat {
  /** `YYYY-MM-DD`, in the timezone the transcript recorded (UTC). */
  day: string;
  tokens: TokenTotals;
}

export interface SessionStats {
  id: string;
  file: string;
  projectDir: string;
  cwd: string | null;
  /** Dominant model by output tokens. */
  model: string | null;
  tokens: TokenTotals;
  /** Subagent and workflow transcripts spawned under this session. */
  agentFiles: number;
  /** The share of `tokens` that came from those subagent transcripts. */
  agentTokens: TokenTotals;
  toolCalls: number;
  mcpCalls: number;
  /** Approximate: counts `user` records that are not tool-result echoes. */
  userMessages: number;
  firstMs: number;
  lastMs: number;
  sizeBytes: number;
}

export interface ProjectStats {
  dirName: string;
  cwd: string;
  label: string;
  sessionCount: number;
  agentFiles: number;
  tokens: TokenTotals;
  models: ModelStat[];
  tools: NameCount[];
  mcp: McpStat[];
  firstMs: number;
  lastMs: number;
  sizeBytes: number;
}

export interface StatsSummary {
  tokens: TokenTotals;
  models: ModelStat[];
  tools: NameCount[];
  mcp: McpStat[];
  days: DayStat[];
  projects: ProjectStats[];
  sessions: SessionStats[];
  sessionCount: number;
  agentFileCount: number;
  sizeBytes: number;
  /** Servers configured in `~/.claude.json` that never appear in a tool call. */
  unusedMcpServers: string[];
  /** Files whose appended bytes were read on this call — 0 on a warm rescan. */
  filesRead: number;
  bytesRead: number;
  scanMs: number;
  generatedAtMs: number;
}

/* ---------- CLI control protocol ---------- */

/*
 * Shapes returned by `control_request` frames on the chat's stdin/stdout.
 *
 * These are the CLI's own panel data — what `/model`, `/mcp` and `/context`
 * render in the interactive TUI. A `--print` session refuses to run those
 * commands (they are Ink components), but it answers every request below, so
 * the panels can be rebuilt here. See `src/lib/control.ts`.
 */

/** One entry of the CLI's slash-command catalog, from `initialize`. */
export interface SlashCommand {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
}

export interface ModelOption {
  value: string;
  resolvedModel: string;
  displayName: string;
  description: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsFastMode?: boolean;
  supportsAutoMode?: boolean;
}

export interface AgentSummary {
  name: string;
  description: string;
}

export interface AccountInfo {
  email?: string;
  organization?: string;
  subscriptionType?: string;
  apiProvider?: string;
}

/**
 * Everything the CLI reports about a freshly connected session.
 *
 * `commands` is already filtered to what this environment can actually run:
 * the interactive-only commands (`/help`, `/status`, `/permissions`) are absent,
 * which is exactly the set mangouste supplies itself.
 */
export interface InitializeResult {
  commands: SlashCommand[];
  models: ModelOption[];
  agents: AgentSummary[];
  account: AccountInfo | null;
  output_style: string | null;
  available_output_styles: string[];
  current_permission_mode: string | null;
  session_state: string | null;
  pid: number | null;
}

export interface McpServerStatus {
  name: string;
  /** `connected` | `pending` | `needs-auth` | `failed` | `disabled`. */
  status: string;
  scope?: string;
  config?: { type?: string; url?: string; command?: string };
}

export interface McpStatusResult {
  mcpServers: McpServerStatus[];
}

export interface ContextCategory {
  name: string;
  tokens: number;
  /** Deferred tool schemas are counted but not yet loaded into the prompt. */
  isDeferred?: boolean;
}

export interface ContextUsageResult {
  categories: ContextCategory[];
  totalTokens: number;
  maxTokens: number;
  percentage: number;
}

/** One plan rate-limit window. Keys with a different shape are skipped by the panel. */
export interface RateLimitWindow {
  utilization: number;
  resets_at: string | null;
}

export interface ControlUsageResult {
  session: {
    total_cost_usd: number;
    total_duration_ms: number;
    total_lines_added: number;
    total_lines_removed: number;
  };
  subscription_type: string | null;
  rate_limits_available: boolean;
  /** Window name to utilization. Null entries mean the plan has no such window. */
  rate_limits: Record<string, unknown> | null;
}

export interface ControlSettingsResult {
  effective: Record<string, unknown>;
  sources?: Record<string, unknown>;
  /**
   * What the session runs at right now, resolved for its model. The settings
   * above only feed into this: a session effort set over the control channel
   * shows here and in no settings layer. `effort` is null for an effort the
   * CLI has no level name for.
   */
  applied?: { model?: string; effort?: string | null };
}

export interface BinaryVersionResult {
  version: string;
  buildTime?: string;
}

export interface ReloadSkillsResult {
  skills: SlashCommand[];
}

export interface ReloadPluginsResult {
  commands: SlashCommand[];
  agents?: AgentSummary[];
}

/** One published GitHub release, as `update::fetch_release` reduces it. */
export interface Release {
  /** The tag with its `v` stripped, so it compares against the bundle version. */
  version: string;
  /** The tag as GitHub has it. */
  tag: string;
  name: string;
  /** Release body, verbatim markdown. Empty when the notes are blank. */
  notes: string;
  /** The release page, which is where the downloads are. */
  url: string;
  publishedAt: string | null;
  prerelease: boolean;
}
