import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  claudeInterrupt,
  claudeSend,
  claudeSendRaw,
  clipboardImage,
  onPermissionRequest,
  onPermissionWithdrawn,
  permissionRespond,
  claudeStart,
  claudeDetach,
  claudeKill,
  claudeRestart,
  accountList,
  onClaudeDebug,
  onClaudeExit,
  onClaudeMessage,
  onClaudeStderr,
  onClaudeToolActivity,
  homeDir,
  imageFile,
  statPaths,
  readSessionTranscript,
  readSessionWindow,
  searchFiles,
} from "../lib/ipc";
import { titleOf } from "../lib/accountNames";
import {
  abortControl,
  controlApplyFlagSettings,
  controlInitialize,
  controlReloadPlugins,
  controlSetModel,
  controlSetPermissionMode,
  controlSettings,
  resolveControlResponse,
} from "../lib/control";
import {
  buildAnswers,
  isComplete,
  OTHER_LABEL,
  parseQuestions,
  togglePick,
  type ParsedQuestion,
} from "../lib/questions";
import {
  applyCompletion,
  buildMenu,
  detectTrigger,
  filterMenu,
  parseCommandEcho,
  parseSlash,
  toNative,
  type ComposerTrigger,
  type NativeCommand,
} from "../lib/slashCommands";
import { baseName, resolvePath } from "../lib/paths";
import { insertMentions, isImagePath, mentionFor, partitionDrop } from "../lib/dropFiles";
import { dropRegistry, DROP_ATTR, PATH_MIME, splitDrop } from "../lib/dropTargets";
import { modeLabel, nextMode } from "../lib/permissionModes";
import { composerSend, holding, removeSent } from "../lib/attachments";
import { EDITABLE, escapeInterrupts } from "../lib/escapeInterrupt";
import { createLinkActions, type LinkOpeners } from "../lib/linkActions";
import { sendDirectTurns, shareInFlight } from "../lib/directTurns";
import { keepIfSame, trimItems, type ItemBudget } from "../lib/trimItems";
import { ComposerBar } from "./ComposerBar";
import { Activity } from "./Activity";
import { ComposerMenu, type ComposerMenuItem } from "./ComposerMenu";
import { ControlPanel } from "./ControlPanels";
import { Markdown } from "./Markdown";
import { LinkContext, LinkedText, refreshPathLinks, type LinkActions } from "./LinkedText";
import { DiffView, ToolDiff, toolDiffLines } from "./Viewer";
import { highlightCode, highlightLines, languageForPath, TOOL_HIGHLIGHT_MAX } from "../lib/highlight";
import { revealer } from "../lib/reveal";
import {
  classifyOutput,
  mergeToolResults,
  parseNumberedLines,
  toolResultText,
  type NumberedLine,
  type NumberedText,
} from "../lib/toolOutput";
import { cliDebugEnabled, logDebug } from "../lib/debugLog";
import {
  FEEDBACK_ARGS,
  opensTools,
  showsSubagents,
  tailsActivity,
  type FeedbackLevel,
} from "../lib/feedback";
import {
  effortArgs,
  effortOutcome,
  liveEffortSetting,
  type EffortLevel,
} from "../lib/effort";
import { hiddenLabel, previewDiff } from "../lib/editPreview";
import { recallThinking, rememberThinking } from "../lib/thinkingStore";
import { isMetaRecord } from "../lib/transcriptRecords";
import {
  chatTimesShown,
  chatTimesVersion,
  setChatTimesShown,
  stampTitle,
  stampsFor,
  subscribeChatTimes,
  type ChatStamp,
} from "../lib/chatTimes";
import { parseBackgroundLaunch } from "../lib/outputFollow";
import type { ProbeProcess } from "../lib/processTree";
import { onPluginsChanged } from "../lib/plugins";
import { OutputFollow } from "./OutputFollow";
import {
  COMPOSER_DEFAULT,
  composerHeight,
  resetComposerHeight,
  resizeComposer,
  subscribeComposerHeight,
} from "../lib/composerHeight";
import { Resizer } from "../layout/Split";
import { copyText } from "../lib/editing";
import { CHORD } from "../lib/keybindings";
import { appendToDraft, type DirectRequest, type PasteRequest } from "../lib/quickPrompts";
import { markServed, servedUpTo, unserved } from "../lib/servedRequests";

/** One empty list, so a pane with none does not see a new one each render. */
const NO_DIRECT: DirectRequest[] = [];
import { useMenu, type MenuEntry } from "../lib/menu";
import type {
  ClaudeFrame,
  InitializeResult,
  ModelOption,
  PermissionRequest,
  ContentBlock,
  TextBlock,
  ThinkingBlock,
  ToolResultBlock,
  ToolUseBlock,
} from "../lib/types";

interface ChatPaneProps {
  chatId: string;
  cwd: string;
  /**
   * Whether this pane is the one on screen.
   *
   * Hidden panes keep streaming. Coming to the front is what focuses the
   * composer; the scroll pin needs no help, since a `display: none` box measures
   * zero and the log's size observer fires the moment it measures again.
   */
  visible: boolean;
  /**
   * The tab in front, when two sessions share the centre pane and both are
   * `visible`. Only this one answers Escape. Defaults to `visible`.
   */
  front?: boolean;
  /**
   * Restored but never shown: hold off the spawn and the transcript read.
   *
   * Distinct from `visible` — that means "on screen now", this means "has never
   * been shown". Restored tabs all mount at boot, and a warm mount costs a
   * `claude` process and a transcript read each; eight restored tabs
   * must not spawn eight CLIs before the first click. Both costs are paid on
   * first activation instead.
   */
  cold: boolean;
  /** Session uuid to resume; `null` starts a fresh transcript. */
  resume: string | null;
  /**
   * Resume `resume` as a fork: the CLI copies the conversation into a new
   * session id and leaves the original alone. Only until the fork's own id is
   * known; after that the pane resumes the fork like any other session.
   */
  fork?: boolean;
  /** Transcript path backing `resume`, used to render history. */
  resumeFile: string | null;
  /**
   * Where in the transcript to open, when something asked for a specific moment
   * rather than for the session as a whole. Null means the tail, as always.
   */
  anchor: ChatAnchor | null;
  onSessionId: (sessionId: string) => void;
  onOpenFile: (path: string) => void;
  /**
   * A path link clicked in the transcript, already absolute: the file, at the
   * line the text named. Falls back to `onOpenFile` when absent.
   */
  onOpenFileAt?: (path: string, line: number | null, column: number | null) => void;
  /** A folder link clicked in the transcript, already absolute. */
  onRevealDir?: (path: string) => void;
  /**
   * Technical state of the transport, for the status bar.
   *
   * Separate from the whimsical activity line in the transcript: this is the
   * one that answers "why is nothing moving".
   */
  onPhase: (phase: string) => void;
  /**
   * Coarse state of this chat, for its tab's status dot.
   *
   * Reported by every pane including hidden ones — the whole point is a tab you
   * are not looking at telling you it finished, or that it is blocked on you.
   * Shares the sessions rail's vocabulary so both read from one set of colours.
   */
  onStatus: (status: "active" | "awaiting" | "finished" | "interrupted" | "idle") => void;
  /**
   * Transient notices — spawn failures, stderr, exits.
   *
   * These are about the process, not the conversation, so they belong in the
   * status bar rather than interleaved with what Claude actually said.
   */
  onSystemMessage: (text: string) => void;
  /** Lifts live model/context/cost so the status panel can show them. */
  /** Default permission mode for newly spawned processes. */
  permissionMode: string;
  /** Default `--model` alias for newly spawned processes, or "default" for none. */
  model: string;
  /** Picking a model here becomes the default the next pane spawns with. */
  onModel: (alias: string) => void;
  /** How much of a turn this pane narrates while it runs. */
  feedback: FeedbackLevel;
  /** Picking a level here becomes the default the next pane spawns with. */
  onFeedback: (level: FeedbackLevel) => void;
  /** Thinking effort for newly spawned processes. */
  effort: EffortLevel;
  /** Picking an effort here becomes the default the next pane spawns with. */
  onEffort: (level: EffortLevel) => void;
  /** Text the composer opens with. Read once, at mount. */
  initialDraft?: string;
  /** A saved prompt to drop into the composer, and send when it asks to be. */
  pasteRequest?: PasteRequest | null;
  /** Turns to send without touching the composer, served once each by token. */
  directRequests?: DirectRequest[];
  /**
   * The composer went from empty to holding something, or back.
   *
   * Under this pane's `chatId`. Images count, and so does one still being read.
   * A pane that unmounts with a draft reports it gone, because it is.
   */
  onHasDraft?: (id: string, hasDraft: boolean) => void;
  onStats: (stats: {
    sessionId: string | null;
    model: string | null;
    contextTokens: number;
    costUsd: number | null;
  }) => void;
}

/** Rendered conversation entry, derived from one or more stream-json frames. */
/**
 * One thing the log shows, before it is flattened into rows.
 *
 * `atMs` is when it happened: the record's own `timestamp` for history, the
 * moment of arrival for a live frame, which carries none. Optional because a
 * record can lack a parseable one, and a row with no time gets no stamp rather
 * than a guessed one.
 */
type ChatItem = { key: string; atMs?: number } & (
  | { kind: "user"; text: string }
  | { kind: "assistant"; blocks: ContentBlock[] }
  | {
      kind: "result";
      text: string;
      costUsd?: number;
      turns?: number;
      isError: boolean;
      /**
       * What started the turn this ended, when it was not the user.
       *
       * `origin.kind` off the frame — `task-notification` for the turn the CLI
       * re-invokes itself for when a background agent reports back.
       */
      origin?: string | null;
      /**
       * A later turn began with no user input, so this "complete" was premature.
       *
       * Set in hindsight, because it can only be known in hindsight: measured
       * against the real CLI, the first of the two result frames carries
       * `subtype: success`, `stop_reason: end_turn`, `terminal_reason:
       * completed`, `queued_turn_count: 0` and a `subagent_stats` already
       * reporting the agent as completed — byte for byte what a genuinely final
       * result carries. Nothing in it can be read as "more is coming".
       */
      superseded?: boolean;
    }
  | { kind: "permission"; request: PermissionRequest; decided: string | null }
  /**
   * The inside of a subagent, forwarded by the CLI at the `verbose` level.
   *
   * Kept apart from `assistant` rather than merged into it because it is not this
   * conversation talking: a fan-out's text arriving as a plain assistant bubble
   * would read as the main turn answering, and its usage and phase would clobber
   * the real turn's spinner. `parentId` is the `tool_use` that started it, which
   * is how the row learns whose reasoning it is showing.
   */
  | { kind: "subagent"; parentId: string; blocks: ContentBlock[] }
  // A command answered in-app over the control protocol. The item only names
  // the command; the panel fetches its own data, so an answer arriving does not
  // re-render the timeline.
  | { kind: "panel"; command: NativeCommand; args: string }
  /**
   * Something the pane did to its own process, said out loud.
   *
   * The composer's switches change a running session over the control channel,
   * and until this row existed the only evidence was the button highlighting
   * itself — indistinguishable from a switch the CLI refused. `action` carries
   * the one gesture that would finish the job, for the cases the live process
   * cannot do: the CLI will not raise a session to `bypassPermissions` unless it
   * was launched there, so the offer is a restart, which resumes the same
   * session id and keeps the transcript.
   */
  | { kind: "notice"; text: string; tone: NoticeTone; action?: NoticeAction | null }
);

type NoticeTone = "info" | "warn";

/**
 * The permission and question cards nobody has answered yet.
 *
 * The only rows with no copy on disk: a history read that replaces the log has
 * to carry them over, or the CLI stays blocked on a card that is gone.
 */
const openAsks = (items: ChatItem[]): ChatItem[] =>
  items.filter((item) => item.kind === "permission" && item.decided === null);

/** Named rather than a closure so an item stays plain data, like every other. */
interface NoticeAction {
  label: string;
  kind: "restart";
}

/** Everything a control panel needs that is not in its timeline entry. */
interface PanelContext {
  chatId: string;
  cwd: string;
  sessionId: string | null;
  catalog: InitializeResult | null;
  permissionMode: string;
  onModelApplied: (value: string) => void;
  onPermissionModeApplied: (mode: string) => void;
}

/**
 * The one tool whose card fills its input in rather than guarding it.
 *
 * `AskUserQuestion` reads its answers back out of the permission reply's
 * `updatedInput`, so allowing it unchanged hands the tool a question with no
 * answer and it dies. Its card renders the options as buttons and "allow"
 * means "here is what I picked". Every other tool gets the plain allow/deny.
 */
const QUESTION_TOOL = "AskUserQuestion";

/**
 * CLI `--model` aliases, plus a sentinel for "don't pass the flag at all".
 *
 * `MODEL_DEFAULT` is not an alias the CLI accepts — it maps to a null
 * `StartOptions.model`, letting the CLI's own configured default win.
 */
const MODEL_DEFAULT = "default";
const MODELS = [MODEL_DEFAULT, "mythos", "fable", "opus", "sonnet", "haiku"] as const;

/**
 * Picker names the CLI has no `--model` alias for, mapped to the full id it
 * does accept. The CLI answers a bare `mythos` with `unrecognized_model`.
 */
const MODEL_IDS: Readonly<Record<string, string>> = { mythos: "claude-mythos-5-1" };

/** What a picker name sends to the CLI: null for its default, else an alias or id. */
const modelArg = (alias: string): string | null =>
  alias === MODEL_DEFAULT ? null : (MODEL_IDS[alias] ?? alias);

/**
 * The exact model behind the alias, for beside its name.
 *
 * `live` is the id the stream reported, passed only for the alias the process
 * runs as, so it wins there. Other aliases fall back to what the CLI's
 * `initialize` catalog says they resolve to, then to a pinned id, and to the
 * bare alias before the catalog has arrived (a pane that never started).
 */
function modelDetail(alias: string, options: readonly ModelOption[], live: string | null): string {
  if (live) return live;
  const option = options.find((o) => o.value === alias);
  return option?.resolvedModel ?? option?.displayName ?? MODEL_IDS[alias] ?? "";
}

/** Sent after a respawn cut a turn short, so the session finishes what it started. */
const RESUME_AFTER_RESTART =
  "The session was restarted to apply a settings change, which interrupted your last turn. Carry on from where you left off.";

/// Conversational entries loaded when resuming. Transcripts reach thousands of
/// records, and only the recent tail is worth rendering. The backend counts
/// turns and tool results only, not the CLI's bookkeeping lines, so this is
/// close to the number of rows a resume puts on screen, in every open pane.
const HISTORY_LIMIT = 250;

/**
 * Records rendered either side of an anchored record, and the step a "load
 * earlier" click adds.
 *
 * Smaller than `HISTORY_LIMIT` per side on purpose: an anchored view exists to
 * put one turn on screen with enough around it to read, and every extra record
 * is one more row between the match and the top of the viewport.
 */
const WINDOW_RECORDS = 150;

/**
 * Where in a transcript a pane was asked to open.
 *
 * Minted by whatever made the request (a transcript search hit, today) rather
 * than by the pane, so asking twice for the same offset — clicking the same
 * match again after scrolling away — re-jumps instead of being deduplicated
 * into nothing. That is what `token` is for; the pane only ever compares it.
 */
export interface ChatAnchor {
  /** The session this request is for; a pane ignores anyone else's. */
  sessionId: string;
  /** Byte offset of the record to open on, or null for the live tail. */
  offset: number | null;
  token: number;
}

/** An anchored view of the log, and what is missing either side of it. */
interface AnchoredView {
  offset: number;
  before: number;
  after: number;
  /** Item key the log is scrolled to and marks, from `hydrate`. */
  key: string | null;
  atStart: boolean;
  atEnd: boolean;
}

/**
 * Hard cap on the conversation's own items.
 *
 * The list is not virtualized, so every append re-reconciles the whole thing.
 * An unbounded transcript is also what let a runaway render loop accumulate
 * enough state to wedge the app.
 */
const MAX_ITEMS = 1500;

/**
 * Forwarded subagent frames kept beside them, on a cap of their own so a
 * fan-out cannot push the conversation out. Half as many: at `verbose` these
 * are rows too, and at `normal` they are only kept in case the level is raised.
 */
const MAX_SUBAGENT_ITEMS = 750;

const ITEM_BUDGET: ItemBudget = { main: MAX_ITEMS, subagent: MAX_SUBAGENT_ITEMS };

/**
 * Live tool results kept per pane. Twice the row cap: results outlive the rows
 * they belong to once `items` is trimmed, and without a bound of their own a
 * long unattended session held every file read and bash dump it ever saw.
 */
const MAX_TOOL_RESULTS = MAX_ITEMS * 2;

/** The same for the results of subagents' own calls. */
const MAX_SUBAGENT_RESULTS = MAX_SUBAGENT_ITEMS * 2;

/** Scroll is pinned to the bottom while the user is within this many pixels of it. */
const STICKY_THRESHOLD_PX = 120;

function blocksOf(frame: ClaudeFrame): ContentBlock[] {
  const content = frame.message?.content;
  if (Array.isArray(content)) return content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return [];
}

/* The union has an open-ended member, so `block.type === "..."` alone does not
   narrow. These guards check the payload shape as well. */

const isText = (block: ContentBlock): block is TextBlock =>
  block.type === "text" && typeof (block as TextBlock).text === "string";

const isThinking = (block: ContentBlock): block is ThinkingBlock =>
  block.type === "thinking" && typeof (block as ThinkingBlock).thinking === "string";

const isToolUse = (block: ContentBlock): block is ToolUseBlock =>
  block.type === "tool_use" && typeof (block as ToolUseBlock).name === "string";

const isToolResult = (block: ContentBlock): block is ToolResultBlock =>
  block.type === "tool_result" && typeof (block as ToolResultBlock).tool_use_id === "string";


/**
 * Render a tool's input for the IN pane.
 *
 * A shell command is far more readable as the raw script than as a JSON string
 * with escaped newlines, so single-string inputs are unwrapped.
 */
function formatToolInput(input: Record<string, unknown>): string {
  const keys = Object.keys(input);
  if (keys.length === 1 && typeof input[keys[0]] === "string") {
    return input[keys[0]] as string;
  }
  return Object.entries(input)
    .map(([key, value]) =>
      typeof value === "string" && value.includes("\n")
        ? `${key}:\n${value}`
        : `${key}: ${JSON.stringify(value)}`,
    )
    .join("\n");
}

/* ---------- permission payload rendering ---------- */

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Fields rendered first, in this order, whatever order they arrived in.
 *
 * The bridge carries inputs as `serde_json::Value`, whose default map is a
 * BTreeMap, so every payload reaches the UI alphabetised — which puts a
 * three-line `description` above the `label` it describes. Identity first,
 * prose after; unlisted keys keep their arrival order behind these.
 */
const KEY_ORDER = [
  "header",
  "question",
  "label",
  "name",
  "title",
  "file_path",
  "path",
  "command",
  "pattern",
  "query",
  "url",
  "prompt",
  "multiSelect",
  "description",
];

function orderedEntries(record: Record<string, unknown>): [string, unknown][] {
  const rank = (key: string) => {
    const index = KEY_ORDER.indexOf(key);
    return index === -1 ? KEY_ORDER.length : index;
  };
  // Sort is stable, so same-rank keys stay in the order the payload had them.
  return Object.entries(record).sort(([a], [b]) => rank(a) - rank(b));
}

/** Any JSON value, rendered as labelled structure rather than a JSON dump. */
function PermissionValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="permission-scalar">null</span>;
  }
  if (typeof value === "string") {
    return <span className="permission-text">{value}</span>;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return <span className="permission-scalar">{String(value)}</span>;
  }
  if (Array.isArray(value)) {
    return (
      <ul className="permission-array">
        {value.map((item, index) => (
          <li key={index}>
            <PermissionValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  const record = asRecord(value);
  if (!record) return <span className="permission-text">{String(value)}</span>;
  return (
    <div className="permission-fields">
      {orderedEntries(record).map(([key, child]) => (
        <div className="permission-field" key={key}>
          <span className="permission-key">{key}</span>
          <PermissionValue value={child} />
        </div>
      ))}
    </div>
  );
}

/**
 * `AskUserQuestion`, rendered as the questions it is actually asking — and as
 * the buttons that answer them.
 *
 * The answer shape is the CLI's, not ours: one string per question keyed by the
 * question text, multi-select values joined with `", "`. Unlike the CLI, a
 * bare `Other` with nothing typed in it is not submittable — sending the
 * literal word back as the answer tells the model nothing.
 */
function AskUserQuestionForm({
  input,
  questions,
  locked,
  onSubmit,
  onDeny,
}: {
  input: unknown;
  questions: ParsedQuestion[];
  /** Already answered: the picks stay on screen, but nothing moves. */
  locked: boolean;
  onSubmit: (answers: Record<string, string>) => void;
  onDeny: () => void;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});

  const toggle = useCallback((question: ParsedQuestion, label: string) => {
    setPicked((current) => ({
      ...current,
      [question.question]: togglePick(question, current[question.question] ?? [], label),
    }));
  }, []);

  const answers = useMemo(
    () => buildAnswers(questions, picked, typed),
    [picked, questions, typed],
  );
  const complete = isComplete(questions, answers);

  return (
    <>
      <div className="permission-body">
        <div className="permission-questions">
          {questions.map((question, index) => {
            const chosen = picked[question.question] ?? [];
            return (
              <div className="permission-question" key={index}>
                {question.header && <span className="permission-chip">{question.header}</span>}
                <div className="permission-prompt">{question.question}</div>
                <div className="permission-choices">
                  {[
                    ...question.options,
                    { label: OTHER_LABEL, description: "Answer in your own words" },
                  ].map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      className="permission-choice"
                      aria-pressed={chosen.includes(option.label)}
                      disabled={locked}
                      onClick={() => toggle(question, option.label)}
                    >
                      {/* Label first: the name of the choice, then what it means. */}
                      <span className="permission-option-label">{option.label}</span>
                      {option.description && (
                        <span className="permission-option-note">{option.description}</span>
                      )}
                    </button>
                  ))}
                </div>
                {chosen.includes(OTHER_LABEL) && (
                  <input
                    className="permission-other"
                    placeholder="Your answer"
                    readOnly={locked}
                    value={typed[question.question] ?? ""}
                    onChange={(event) =>
                      setTyped((current) => ({
                        ...current,
                        [question.question]: event.target.value,
                      }))
                    }
                  />
                )}
                <div className="permission-note">
                  {question.multiSelect ? "pick one or more" : "pick one"}
                </div>
              </div>
            );
          })}
        </div>
        <details className="permission-raw">
          <summary>raw arguments</summary>
          <pre className="selectable">{JSON.stringify(input, null, 2)}</pre>
        </details>
      </div>
      {!locked && (
        <div className="permission-actions">
          <button
            className="primary-button"
            disabled={!complete}
            onClick={() => onSubmit(answers)}
          >
            Submit answers
          </button>
          {/* Not "Deny": refusing to answer a question is walking away from it,
              and the model is told exactly that. */}
          <button className="danger-button" onClick={onDeny}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

/**
 * A pending tool call's arguments.
 *
 * A permission decision made on a clipped JSON dump is a decision made on
 * partial information, so the structured view is never scrolled away — only the
 * raw payload, which stays one click behind a disclosure for exact bytes.
 */
const PermissionInput = memo(function PermissionInput({
  toolName,
  input,
}: {
  toolName: string;
  input: unknown;
}) {
  // The prompt for an Edit is the one place a diff is load-bearing: allowing a
  // change means having read it, and `old_string`/`new_string` side by side is
  // not reading it.
  const edit = useMemo(
    () =>
      typeof input === "object" && input !== null
        ? toolDiffLines(toolName, input as Record<string, unknown>)
        : null,
    [input, toolName],
  );
  const record = asRecord(input);
  const filePath = typeof record?.file_path === "string" ? (record.file_path as string) : null;
  // The script of a Bash call is code, and reads as code: the same colours the
  // transcript gives it once it has run.
  const command =
    toolName === "Bash" && typeof record?.command === "string" ? (record.command as string) : null;
  const commandTokens = useMemo(
    () => (command === null ? null : highlightCode(command, "bash", TOOL_HIGHLIGHT_MAX)),
    [command],
  );
  // `AskUserQuestion` is absent here on purpose: a well-formed one is rendered
  // by `AskUserQuestionForm`, and a malformed one belongs in the generic view
  // where the raw payload is the only honest thing to show.
  const known =
    edit !== null ? (
      <>
        {filePath !== null && <div className="count">{filePath}</div>}
        <ToolDiff lines={edit} language={filePath === null ? null : languageForPath(filePath)} />
      </>
    ) : command !== null && record !== null ? (
      <>
        <pre className="permission-command selectable hljs">{commandTokens}</pre>
        <PermissionValue
          value={Object.fromEntries(Object.entries(record).filter(([key]) => key !== "command"))}
        />
      </>
    ) : null;
  return (
    <div className="permission-body">
      {known ?? <PermissionValue value={input} />}
      <details className="permission-raw">
        <summary>raw arguments</summary>
        <pre className="selectable">{JSON.stringify(input, null, 2)}</pre>
      </details>
    </div>
  );
});

interface PendingImage {
  id: string;
  mediaType: string;
  data: string;
  width: number;
  height: number;
}

/** Longest tool summary rendered. A whole heredoc script is not a summary. */
const SUMMARY_MAX = 140;

/**
 * Diff lines an edit shows in the flow before it is opened.
 *
 * A glance, not a read: twelve lines is a small edit whole, and a large one
 * reduced to its shape with a line underneath saying what was left. The card
 * below it is one click away and holds all of it.
 */
const INLINE_DIFF_LINES = 12;

/** One-line gist of a tool call, so a collapsed block still says what it did. */
function toolSummary(name: string, input: Record<string, unknown>): string {
  const pick = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : null);
  const raw =
    pick("file_path") ??
    pick("path") ??
    pick("command") ??
    pick("pattern") ??
    pick("query") ??
    pick("url") ??
    (name === "TodoWrite" ? "update todos" : JSON.stringify(input));
  // Collapse newlines first: a multi-line command rendered on one nowrap line is
  // what blew the chat column past its container and shoved the layout sideways.
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length > SUMMARY_MAX ? `${flat.slice(0, SUMMARY_MAX)}…` : flat;
}

/**
 * The model's own name for what a call is for, when it wrote one.
 *
 * `description` is on every Bash call and every subagent spawn, and until the
 * feedback dial existed it reached only the spinner — where it lives exactly as
 * long as the call does and then is gone. It is the difference between a rail
 * that lists commands and a rail that explains itself, so it becomes the
 * row's headline and the payload moves to its right.
 */
function toolIntent(input: Record<string, unknown>): string | null {
  const description = input.description;
  if (typeof description !== "string") return null;
  const flat = description.replace(/\s+/g, " ").trim();
  if (flat === "") return null;
  return flat.length > SUMMARY_MAX ? `${flat.slice(0, SUMMARY_MAX)}…` : flat;
}

/** Longest line the spinner shows for a tool. */
const SPINNER_DETAIL_MAX = 70;

function clipForSpinner(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SPINNER_DETAIL_MAX ? `${flat.slice(0, SPINNER_DETAIL_MAX)}…` : flat;
}

/**
 * What the spinner says a tool is doing. Bash carries a human-written
 * `description`; everything else falls back to the same gist the collapsed
 * block shows.
 */
function spinnerDetail(name: string, input: Record<string, unknown>): string | null {
  const intent = toolIntent(input);
  if (intent) return clipForSpinner(intent);
  const summary = toolSummary(name, input);
  return summary ? clipForSpinner(summary) : null;
}

/**
 * Best-effort gist of a tool input that is still streaming as partial JSON.
 * The value regex only matches complete escape pairs, so the slice always
 * parses; parse failures still fall back to the raw match.
 */
function previewFromPartialJson(partial: string): string | null {
  const match = partial.match(
    /"(?:description|command|file_path|path|pattern|query|url|prompt)"\s*:\s*"((?:[^"\\]|\\.)*)/,
  );
  if (!match) return null;
  let text: string;
  try {
    text = JSON.parse(`"${match[1]}"`) as string;
  } catch {
    text = match[1];
  }
  return text.trim() ? clipForSpinner(text) : null;
}

/** One-line gist of a frame for the session debug log. */
function frameLabel(frame: ClaudeFrame): string {
  switch (frame.type) {
    case "system":
      return `system · ${frame.subtype ?? "?"}`;
    case "assistant": {
      const parts = blocksOf(frame).map((block) =>
        isToolUse(block) ? `tool_use(${block.name})` : block.type,
      );
      return `assistant · ${parts.join("+") || "empty"}`;
    }
    case "user": {
      const results = blocksOf(frame).filter(isToolResult);
      return results.length > 0 ? `tool_result ×${results.length}` : "user echo";
    }
    case "stream_event": {
      const event = frame.event as { type?: string; delta?: { type?: string } } | undefined;
      return [event?.type, event?.delta?.type].filter(Boolean).join(" · ") || "stream_event";
    }
    case "result":
      return `result · ${frame.subtype ?? "done"}${frame.is_error ? " · error" : ""}`;
    case "control_response": {
      const envelope = frame.response as { subtype?: string; request_id?: string } | undefined;
      return `control_response · ${envelope?.subtype ?? "?"}`;
    }
    default:
      return frame.type;
  }
}

/** The tool call the CLI is waiting on, and since when. */
interface PendingTool {
  name: string;
  detail: string | null;
  /** Null while the model is still typing the call; set once execution starts. */
  startedAt: number | null;
}

/** Reasoning, as inline prose. */
const ThinkingRow = memo(function ThinkingRow({
  text,
  labelled,
}: {
  text: string;
  /** Say what the block is, as `verbose` does. */
  labelled: boolean;
}) {
  return (
    <div className="thinking-block">
      {labelled && <div className="thinking-label">thinking</div>}
      {text}
    </div>
  );
});

/** A Bash call's arguments: the script highlighted as one, the rest dimmed beneath it. */
const BashInput = memo(function BashInput({ input }: { input: Record<string, unknown> }) {
  const command = typeof input.command === "string" ? input.command : null;
  const tokens = useMemo(
    () => (command === null ? null : highlightCode(command, "bash", TOOL_HIGHLIGHT_MAX)),
    [command],
  );
  if (command === null) return <pre className="selectable">{formatToolInput(input)}</pre>;
  const rest = Object.entries(input).filter(([key]) => key !== "command");
  return (
    <pre className="selectable hljs">
      {tokens}
      {rest.length > 0 && (
        <span className="io-meta">
          {"\n" +
            rest
              .map(
                ([key, value]) =>
                  `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
              )
              .join("\n")}
        </span>
      )}
    </pre>
  );
});

/**
 * A file as `Read` returned it: the CLI's own line numbers in a gutter, the
 * text coloured by the file's extension.
 */
const NumberedCode = memo(function NumberedCode({
  lines,
  language,
  trailer,
}: {
  lines: NumberedLine[];
  language: string | null;
  trailer: string | null;
}) {
  const highlighted = useMemo(
    () => highlightLines(lines.map((line) => line.text).join("\n"), language, TOOL_HIGHLIGHT_MAX),
    [lines, language],
  );
  const width = `${String(lines[lines.length - 1]?.number ?? 0).length}ch`;
  return (
    <pre className="selectable code-lines">
      {lines.map((line, index) => (
        <div className="code-line" key={index}>
          <span className="code-ln" style={{ minWidth: width }}>
            {line.number}
          </span>
          <span className="hljs">{highlighted[index]}</span>
        </div>
      ))}
      {trailer !== null && <div className="io-meta">{trailer}</div>}
    </pre>
  );
});

type OutputView =
  | { kind: "numbered"; numbered: NumberedText; language: string | null }
  | { kind: "diff"; text: string; trailer: string | null }
  | { kind: "code"; nodes: ReactNode; trailer: string | null }
  | { kind: "plain"; text: string; trailer: string | null };

/**
 * A tool's result, shown as what it is: a Read as a numbered file, a patch as a
 * patch with per-file sections, JSON as JSON — and everything else as the text
 * it was. A language comes only from a file path or an exact marker, never from
 * a guess at the bytes, which is the rule the CLI and VS Code extension follow.
 */
const ToolOutput = memo(function ToolOutput({
  name,
  input,
  result,
}: {
  name: string;
  input: Record<string, unknown>;
  result: { text: string; isError: boolean };
}) {
  const filePath = typeof input.file_path === "string" ? input.file_path : null;
  // Results are written once, so the sniffing and the tokenising run once per
  // block, not once per re-render of the timeline around it.
  const view = useMemo((): OutputView => {
    if (name === "Read") {
      const numbered = parseNumberedLines(result.text);
      if (numbered !== null) {
        return {
          kind: "numbered",
          numbered,
          language: filePath === null ? null : languageForPath(filePath),
        };
      }
    }
    const { shape, trailer } = classifyOutput(result.text);
    if (shape.kind === "code") {
      return {
        kind: "code",
        nodes: highlightCode(shape.text, shape.language, TOOL_HIGHLIGHT_MAX),
        trailer,
      };
    }
    return { ...shape, trailer };
  }, [filePath, input, name, result]);

  switch (view.kind) {
    case "numbered":
      return (
        <NumberedCode
          lines={view.numbered.lines}
          language={view.language}
          trailer={view.numbered.trailer}
        />
      );
    case "diff":
      return (
        <div className="tool-out">
          <DiffView patch={view.text} />
          {view.trailer !== null && <div className="io-meta">{view.trailer}</div>}
        </div>
      );
    case "code":
      return (
        <pre className="selectable hljs">
          {view.nodes}
          {view.trailer !== null && <span className="io-meta">{"\n" + view.trailer}</span>}
        </pre>
      );
    default:
      return (
        <pre className="selectable">
          {view.text ? <LinkedText text={view.text} /> : "(no output)"}
          {view.trailer !== null && <span className="io-meta">{"\n" + view.trailer}</span>}
        </pre>
      );
  }
});

const ToolBlock = memo(function ToolBlock({
  block,
  result,
  onOpenFile,
  level,
  liveOutput = null,
}: {
  block: ToolUseBlock;
  result: { text: string; isError: boolean } | undefined;
  onOpenFile: (path: string) => void;
  level: FeedbackLevel;
  /**
   * The file this call is writing its output to, while it runs. Shown where
   * the result will land, so an open card is a followed one.
   */
  liveOutput?: string | null;
}) {
  // Closed until the reveal queue gets to it, even at `verbose`. Same as the
  // thinking fold in that the dial wins over an earlier click, so raising the
  // level opens the rows you were already looking at — but opened a few per
  // frame, newest first, rather than all in one render. A live row waits one
  // frame at most; a long history fills in above the fold over a second or
  // so with the app still answering. Lowering the level closes at once, which
  // is cheap.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!opensTools(level)) {
      setOpen(false);
      return;
    }
    return revealer.add(() => setOpen(true));
  }, [level]);
  // Blocks are appended once and never mutated, so this survives re-renders
  // caused by a result arriving — the stringify/regex work runs once per block.
  const summary = useMemo(() => toolSummary(block.name, block.input), [block]);
  const intent = useMemo(() => toolIntent(block.input), [block]);
  // An edit is a diff, not a pair of opaque strings: `old_string`/`new_string`
  // side by side made a two-line change unreadable. Null for every other tool,
  // which keeps the raw dump for anything this cannot render faithfully.
  const diffLines = useMemo(() => toolDiffLines(block.name, block.input), [block]);
  // What of it rides in the conversation itself, rather than inside the card.
  const preview = useMemo(
    () => (diffLines === null ? null : previewDiff(diffLines, INLINE_DIFF_LINES)),
    [diffLines],
  );
  const filePath =
    typeof block.input.file_path === "string" ? (block.input.file_path as string) : null;
  // The grammar an edit's diff is coloured in comes from the file's own name.
  const language = filePath === null ? null : languageForPath(filePath);
  // Clickable file references are the main thing a terminal cannot do. The
  // handler rides whichever span is actually showing the path — with an intent
  // headline the payload moves to the second span, and the link must move with
  // it rather than sit on prose that does not name a file.
  const openPath = filePath
    ? (event: { stopPropagation: () => void }) => {
        event.stopPropagation();
        onOpenFile(filePath);
      }
    : undefined;
  const pathStyle = filePath ? { textDecoration: "underline", cursor: "pointer" } : undefined;
  // A backgrounded command's card is done the moment it launches; its output
  // keeps going in a file the result names, which is what following reads.
  const launch = useMemo(
    () => (block.name === "Bash" && result ? parseBackgroundLaunch(result.text) : null),
    [block, result],
  );
  const [following, setFollowing] = useState(false);

  return (
    <div className="tool-block" data-error={result?.isError ?? false}>
      <div
        className="tool-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          // Reachable by keyboard like the disclosure it is. Only on the head
          // itself, so Enter in the path link inside still opens the file.
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <span className="twisty">{open ? "▾" : "▸"}</span>
        <span className="tool-name">{block.name}</span>
        {intent === null ? (
          <span className="tool-summary" onClick={openPath} style={pathStyle}>
            {summary}
          </span>
        ) : (
          <>
            <span className="tool-summary" data-intent="true">
              {intent}
            </span>
            <span className="tool-target" onClick={openPath} style={pathStyle}>
              {summary}
            </span>
          </>
        )}
        {launch && (
          <button
            type="button"
            className="tool-follow"
            aria-pressed={following}
            title={launch.outputPath}
            onClick={(event) => {
              event.stopPropagation();
              setFollowing((v) => !v);
            }}
          >
            {following ? "unfollow" : "follow output"}
          </button>
        )}
      </div>
      {launch && following && (
        <OutputFollow
          path={launch.outputPath}
          label={`background ${launch.id}`}
          onClose={() => setFollowing(false)}
        />
      )}
      {/* The change itself, in the flow, while the turn is still running.
          Without it a session at work is a list of file names: the diff is
          already synthesised for the card and the permission prompt, and
          watching a session edit code is the reason to have this window open
          rather than a terminal. Clipped to a glance — the card underneath is
          where the whole thing lives. */}
      {!open && preview !== null && (
        <div className="tool-diff-inline" onClick={() => setOpen(true)}>
          <ToolDiff lines={preview.lines} language={language} />
          {preview.hidden > 0 && (
            <div className="diff-meta tool-diff-more">{hiddenLabel(preview.hidden)}</div>
          )}
        </div>
      )}
      {open && (
        <>
          <div className="tool-io">
            <span className="io-tag">IN</span>
            {block.name === "Bash" ? (
              <BashInput input={block.input} />
            ) : diffLines === null ? (
              <pre className="selectable">{formatToolInput(block.input)}</pre>
            ) : (
              <ToolDiff lines={diffLines} language={language} />
            )}
          </div>
          {result ? (
            <div className="tool-io" data-error={result.isError}>
              <span className="io-tag">OUT</span>
              <ToolOutput name={block.name} input={block.input} result={result} />
            </div>
          ) : (
            liveOutput && (
              <div className="tool-io" data-live="true">
                <span className="io-tag">LIVE</span>
                <OutputFollow path={liveOutput} label="running" />
              </div>
            )
          )}
        </>
      )}
    </div>
  );
});

/**
 * The chat pane: a `claude` process rendered as a conversation.
 *
 * Frames arrive from Rust untouched, so anything the CLI emits is representable
 * here; unknown block types fall through to a JSON dump rather than vanishing.
 */
/**
 * Turn stored transcript records into rendered items.
 *
 * Transcript records carry the same `type`/`message` shape as live stream-json
 * frames, so one mapping serves both. Tool results are hoisted out separately
 * because they arrive as `user` records referencing an earlier `tool_use`.
 */
/**
 * When a transcript record was written, or undefined for a live frame.
 *
 * Live stream-json carries no timestamp, so those are stamped on arrival by
 * `appendItem` instead — the two are minutes apart at worst, and only while a
 * turn is streaming.
 */
function frameTimeMs(frame: ClaudeFrame): number | undefined {
  if (!frame.timestamp) return undefined;
  const ms = Date.parse(frame.timestamp);
  return Number.isFinite(ms) ? ms : undefined;
}

function hydrate(
  records: ClaudeFrame[],
  generation: number,
  /**
   * Index of the record the view should open on, from a search hit.
   *
   * Reported back as the key of the item it produced, because records and items
   * are not one to one: a tool-result echo renders nothing, an assistant record
   * renders one row per block. When the anchored record itself renders nothing,
   * the first item after it stands in — it is the next thing you can actually
   * see, and it is one line from what matched.
   */
  anchorAt?: number,
): {
  items: ChatItem[];
  toolResults: Record<string, { text: string; isError: boolean }>;
  anchorKey: string | null;
} {
  const items: ChatItem[] = [];
  const toolResults: Record<string, { text: string; isError: boolean }> = {};
  // Namespaced by generation: a second hydration must not reuse "h0", "h1"…
  let key = 0;
  const historyKey = () => `h${generation}-${key++}`;

  const fold = (record: ClaudeFrame) => {
    const blocks = blocksOf(record);
    const atMs = frameTimeMs(record);
    if (record.type === "assistant") {
      // Thinking is written to disk as a signature and an empty string, so a
      // resumed session's reasoning can only come from what this app kept while
      // the turn was live. A block with no remembered text renders as it always
      // did: not at all.
      const restored = blocks.map((block) =>
        isThinking(block) && !block.thinking
          ? { ...block, thinking: recallThinking(block.signature) ?? "" }
          : block,
      );
      if (restored.length > 0) {
        items.push({ kind: "assistant", key: historyKey(), atMs, blocks: restored });
      }
      return;
    }
    if (record.type !== "user") return;

    const results = blocks.filter(isToolResult);
    if (results.length > 0) {
      for (const result of results) {
        toolResults[result.tool_use_id] = {
          text: toolResultText(result.content),
          isError: Boolean(result.is_error),
        };
      }
      return; // Tool-result echo, not something the human typed.
    }
    // Written for the model: a command's caveat, a skill's body, a reminder.
    if (isMetaRecord(record)) return;
    const text = blocks.filter(isText).map((b) => b.text).join("");
    if (text.trim()) items.push({ kind: "user", key: historyKey(), atMs, text });
  };

  let anchorKey: string | null = null;
  let wanted = anchorAt !== undefined;
  for (const [index, record] of records.entries()) {
    const before = items.length;
    fold(record);
    if (wanted && index >= (anchorAt as number) && items.length > before) {
      anchorKey = items[before].key;
      wanted = false;
    }
  }
  // The anchor was at the very end, or everything from it on renders nothing:
  // the last visible row is the closest place to put you.
  if (wanted && items.length > 0) anchorKey = items[items.length - 1].key;

  return { items, toolResults, anchorKey };
}

/**
 * One row on the timeline rail.
 *
 * Each tool call is its own entry rather than nested inside an assistant
 * bubble, so the rail reads as a sequence of actions — matching how the
 * official Claude Code plugin renders a turn.
 */
type TimelineEntry = { key: string; state?: string; atMs?: number } & (
  | { kind: "user"; text: string }
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | {
      kind: "subagent";
      /** The subagent's type where the spawn named one, else the tool's name. */
      label: string | null;
      /**
       * What the subagent produced.
       *
       * A forwarded frame carries whatever the agent's own turn carried — the
       * CLI's `--forward-subagent-text` also sends its `tool_use` blocks, and
       * dropping those would show a fan-out reasoning and concluding with no
       * account of what it actually read.
       */
      inner:
        | { kind: "text"; text: string }
        | { kind: "thinking"; text: string }
        | { kind: "tool"; block: ToolUseBlock };
    }
  | { kind: "tool"; block: ToolUseBlock }
  | { kind: "unknown"; block: ContentBlock }
  | { kind: "permission"; request: PermissionRequest; decided: string | null }
  | { kind: "panel"; command: NativeCommand; args: string }
  | { kind: "notice"; text: string; tone: NoticeTone; action?: NoticeAction | null }
  | {
      kind: "result";
      text: string;
      isError: boolean;
      turns?: number;
      costUsd?: number;
      origin?: string | null;
      superseded?: boolean;
    }
);

/**
 * A row's text, for "Copy Message".
 *
 * Only the rows that are prose or a payload have one; a permission card and a
 * turn summary are UI, not content, so they return null and the item is dropped
 * from the menu rather than copying a rendering of itself.
 */
function entryText(entry: TimelineEntry): string | null {
  switch (entry.kind) {
    case "user":
    case "text":
    case "thinking":
      return entry.text;
    case "subagent":
      return entry.inner.kind === "tool"
        ? JSON.stringify(entry.inner.block.input, null, 2)
        : entry.inner.text;
    case "tool":
      return JSON.stringify(entry.block.input, null, 2);
    case "unknown":
      return JSON.stringify(entry.block, null, 2);
    case "result":
      return entry.text || null;
    // Prose about the session rather than part of it, but short and worth
    // pasting into a bug report — which is mostly what it is written for.
    case "notice":
      return entry.text;
    default:
      return null;
  }
}

/** Flatten chat items into rail entries, one per visible action. */
function toTimeline(
  items: ChatItem[],
  toolResults: Record<string, { text: string; isError: boolean }>,
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  /**
   * `tool_use` id → what to call the subagent it started.
   *
   * Built as the loop goes rather than up front: a forwarded block always
   * follows the spawn that caused it, so by the time one is reached its parent
   * has been seen. A miss is possible — history is truncated to a tail, so the
   * spawn can be off the top — and reads as an unlabelled row, not a crash.
   */
  const agentLabels = new Map<string, string>();
  for (const item of items) {
    // Every row an item produces happened when the item did, so the time is
    // applied once here instead of at a dozen pushes.
    const push = (entry: TimelineEntry) => entries.push({ atMs: item.atMs, ...entry });
    switch (item.kind) {
      case "user":
        push({ kind: "user", key: item.key, text: item.text, state: "user" });
        break;
      case "subagent": {
        const label = agentLabels.get(item.parentId) ?? null;
        item.blocks.forEach((block, index) => {
          const key = `${item.key}-${index}`;
          if (isText(block) && block.text.trim()) {
            push({
              kind: "subagent",
              key,
              label,
              inner: { kind: "text", text: block.text },
              state: "assistant",
            });
          } else if (isThinking(block) && block.thinking.trim()) {
            push({
              kind: "subagent",
              key,
              label,
              inner: { kind: "thinking", text: block.thinking },
              state: "thinking",
            });
          } else if (isToolUse(block)) {
            // The agent's own results arrive as forwarded `user` frames and are
            // merged into the same map, so a nested call fills in exactly like
            // one on the main thread.
            const result = toolResults[block.id];
            push({
              kind: "subagent",
              key: block.id ?? key,
              label,
              inner: { kind: "tool", block },
              state: result ? (result.isError ? "error" : "done") : "running",
            });
          }
        });
        break;
      }
      case "assistant":
        item.blocks.forEach((block, index) => {
          const key = `${item.key}-${index}`;
          if (isText(block)) {
            if (block.text.trim()) {
              push({ kind: "text", key, text: block.text, state: "assistant" });
            }
          } else if (isThinking(block)) {
            if (block.thinking.trim()) {
              push({ kind: "thinking", key, text: block.thinking, state: "thinking" });
            }
          } else if (isToolUse(block)) {
            const result = toolResults[block.id];
            const agentType = block.input.subagent_type;
            if (block.id) {
              agentLabels.set(
                block.id,
                typeof agentType === "string" && agentType.trim() ? agentType : block.name,
              );
            }
            push({
              kind: "tool",
              key: block.id ?? key,
              block,
              // No result yet means the tool is still running — the dot is the
              // only place that distinguishes "working" from "finished".
              state: result ? (result.isError ? "error" : "done") : "running",
            });
          } else {
            push({ kind: "unknown", key, block });
          }
        });
        break;
      case "permission":
        push({
          kind: "permission",
          key: item.key,
          request: item.request,
          decided: item.decided,
          state: item.decided ? (item.decided === "deny" ? "error" : "done") : "waiting",
        });
        break;
      case "panel":
        push({
          kind: "panel",
          key: item.key,
          command: item.command,
          args: item.args,
          state: "done",
        });
        break;
      case "notice":
        push({
          kind: "notice",
          key: item.key,
          text: item.text,
          tone: item.tone,
          action: item.action ?? null,
          // A warning is not an error: nothing failed in the pane, the CLI
          // declined something the user can still get another way.
          state: item.tone === "warn" ? "waiting" : "done",
        });
        break;
      case "result":
        push({
          kind: "result",
          key: item.key,
          text: item.text,
          isError: item.isError,
          turns: item.turns,
          costUsd: item.costUsd,
          origin: item.origin,
          superseded: item.superseded,
          // Not the green of a finished turn — it did not finish. `waiting`
          // rather than `running`, which pulses: the waiting is long over, and a
          // row of history animating forever reads as work still in flight.
          state: item.isError ? "error" : item.superseded ? "waiting" : "done",
        });
        break;
    }
  }
  return entries;
}

/**
 * A typed message, or the echo of a slash command the CLI ran.
 *
 * Transcripts record a ran command as `<command-name>` with its output in
 * `<local-command-stdout>`, so a resumed session would otherwise show raw XML
 * in the middle of the conversation.
 */
const UserMessage = memo(function UserMessage({ text }: { text: string }) {
  const echo = useMemo(() => parseCommandEcho(text), [text]);
  if (!echo) {
    return (
      <div className="bubble-user text">
        <LinkedText text={text} />
      </div>
    );
  }
  return (
    <div className="bubble-user">
      {echo.name && (
        <div className="command-echo">
          <span className="command-chip">{echo.name}</span>
          {echo.args && <span className="command-args">{echo.args}</span>}
        </div>
      )}
      {echo.rest && (
        <div className="text">
          <LinkedText text={echo.rest} />
        </div>
      )}
      {echo.stdout.map((chunk, index) => (
        <pre className="command-output selectable" key={`out-${index}`}>
          <LinkedText text={chunk} />
        </pre>
      ))}
      {echo.stderr.map((chunk, index) => (
        <pre className="command-output selectable" data-error="true" key={`err-${index}`}>
          <LinkedText text={chunk} />
        </pre>
      ))}
    </div>
  );
});

/** What a decided card says it did, per tool family. */
const DECIDED_LABELS: Record<string, string> = {
  allow: "allowed",
  deny: "denied",
  withdrawn: "no longer waiting",
};
const ANSWERED_LABELS: Record<string, string> = {
  allow: "answered",
  deny: "dismissed",
  withdrawn: "no longer waiting",
};

/**
 * One tool prompt, pending or decided.
 *
 * Its own component rather than inline in the timeline map because the question
 * form holds state — the options picked so far — and state cannot live in a loop
 * body that re-runs on every frame.
 */
function PermissionCard({
  entry,
  onDecide,
}: {
  entry: Extract<TimelineEntry, { kind: "permission" }>;
  onDecide: (
    request: PermissionRequest,
    behavior: "allow" | "deny",
    always?: boolean,
    updatedInput?: unknown,
  ) => Promise<void>;
}) {
  const { request, decided } = entry;
  const questions = useMemo(
    () => (request.toolName === QUESTION_TOOL ? parseQuestions(request.input) : null),
    [request.input, request.toolName],
  );
  const labels = questions ? ANSWERED_LABELS : DECIDED_LABELS;

  return (
    <div className="permission-card" data-decided={decided ?? ""}>
      <div className="permission-head">
        <span className="permission-tool">{request.toolName}</span>
        <span className="permission-ask">
          {questions ? "wants to ask you" : "wants to run"}
        </span>
      </div>
      {questions ? (
        <AskUserQuestionForm
          input={request.input}
          questions={questions}
          locked={decided !== null}
          // The answers ride back as edited arguments, next to the questions
          // they answer — spread rather than rebuilt, so anything else the tool
          // sent (its `metadata`, a field added after this was written) survives.
          onSubmit={(answers) =>
            void onDecide(request, "allow", false, {
              ...(asRecord(request.input) ?? {}),
              answers,
            })
          }
          onDeny={() => void onDecide(request, "deny")}
        />
      ) : (
        <>
          <PermissionInput toolName={request.toolName} input={request.input} />
          {decided === null && (
            // One contiguous group: a Deny shoved to the far edge reads as
            // belonging to something else.
            <div className="permission-actions">
              <button
                className="primary-button"
                onClick={() => void onDecide(request, "allow")}
              >
                Allow once
              </button>
              {/* Never for the question tool: a standing allow would answer
                  future questions with no answers in them, which is the failure
                  this card exists to fix. A malformed one lands here too. */}
              {request.toolName !== QUESTION_TOOL && (
                <button
                  className="secondary-button"
                  onClick={() => void onDecide(request, "allow", true)}
                >
                  Always allow {request.toolName}
                </button>
              )}
              <button
                className="danger-button"
                onClick={() => void onDecide(request, "deny")}
              >
                Deny
              </button>
            </div>
          )}
        </>
      )}
      {decided !== null && (
        <div className="permission-decided">{labels[decided] ?? decided}</div>
      )}
    </div>
  );
}

/**
 * The rendered timeline rows, split out of ChatPane and memoized so composer
 * keystrokes — which only touch draft state — do not re-reconcile up to
 * MAX_ITEMS rows on every character.
 */
/**
 * The clock gutter for one row.
 *
 * A time where the minute changed, blank where it did not — the column stays
 * the same width either way, so the rows do not jog left and right as stamps
 * come and go. The tooltip carries the full date and time for every row that
 * has one, including the ones the minute rule left blank.
 */
function RowTime({ stamp, atMs }: { stamp: ChatStamp | null; atMs?: number }) {
  return (
    <span className="timeline-time" title={atMs === undefined ? undefined : stampTitle(atMs)}>
      {stamp?.day && <span className="timeline-day">{stamp.day}</span>}
      {stamp?.time ?? ""}
    </span>
  );
}

const Timeline = memo(function Timeline({
  entries,
  toolResults,
  anchorKey,
  onOpenFile,
  onDecide,
  onNoticeAction,
  noticeActionsReady,
  panelContext,
  logMenu,
  level,
  times,
  live,
}: {
  entries: TimelineEntry[];
  toolResults: Record<string, { text: string; isError: boolean }>;
  /**
   * Item key to mark as what a search was looking for, or null.
   *
   * One item can produce several rows — an assistant record renders one per
   * block — and all of them are marked: the record is what matched, and marking
   * only its first block would leave the sentence you searched for unpainted.
   */
  anchorKey: string | null;
  onOpenFile: (path: string) => void;
  onDecide: (
    request: PermissionRequest,
    behavior: "allow" | "deny",
    always?: boolean,
    /** Edited arguments, which is how an answered question travels back. */
    updatedInput?: unknown,
  ) => Promise<void>;
  /** Run a notice's offer — currently only "restart to apply". */
  onNoticeAction: (action: NoticeAction) => void;
  /**
   * Whether that offer can be taken right now.
   *
   * A restart kills the process, so it is held back while a turn is in flight:
   * the mode is already armed for the next spawn, and losing an answer halfway
   * through to apply it is never what the click meant.
   */
  noticeActionsReady: boolean;
  panelContext: PanelContext;
  /** The chat-wide entries a row's menu ends with. */
  logMenu: () => MenuEntry[];
  /** How much of each row to show. */
  level: FeedbackLevel;
  /** Whether the clock gutter shows. */
  times: boolean;
  /** The running Bash call and the file its output is going to. */
  live: { toolId: string; path: string } | null;
}) {
  const menu = useMenu();
  // Null while stamps are off, which is also what keeps the gutter out of the
  // DOM entirely rather than rendering a column of empty spans.
  const stamps = useMemo(() => (times ? stampsFor(entries) : null), [entries, times]);
  return (
    <>
      {entries.map((entry) => (
        <div
          key={entry.key}
          className="timeline-row"
          data-kind={entry.kind}
          data-times={times ? "true" : undefined}
          data-anchor={
            anchorKey !== null &&
            (entry.key === anchorKey || entry.key.startsWith(`${anchorKey}-`))
              ? "true"
              : undefined
          }
          onContextMenu={(event) => {
            const text = entryText(entry);
            menu.openContextMenu(event, [
              text && { label: "Copy Message", run: () => void copyText(text) },
              "separator",
              "editing",
              "separator",
              ...logMenu(),
            ]);
          }}
        >
          {stamps && <RowTime stamp={stamps.get(entry.key) ?? null} atMs={entry.atMs} />}
          <span className="timeline-dot" data-state={entry.state ?? ""} />
          <div className="timeline-body">
            {entry.kind === "user" && <UserMessage text={entry.text} />}

            {entry.kind === "panel" && (
              <ControlPanel
                chatId={panelContext.chatId}
                command={entry.command}
                args={entry.args}
                cwd={panelContext.cwd}
                sessionId={panelContext.sessionId}
                catalog={panelContext.catalog}
                permissionMode={panelContext.permissionMode}
                onModelApplied={panelContext.onModelApplied}
                onPermissionModeApplied={panelContext.onPermissionModeApplied}
              />
            )}

            {entry.kind === "text" && (
              <Markdown onOpenFile={onOpenFile}>{entry.text}</Markdown>
            )}

            {entry.kind === "thinking" && (
              <ThinkingRow text={entry.text} labelled={level === "verbose"} />
            )}

            {entry.kind === "subagent" && (
              <div className="subagent-frame">
                <span className="subagent-label">{entry.label ?? "subagent"}</span>
                {entry.inner.kind === "tool" ? (
                  <ToolBlock
                    block={entry.inner.block}
                    result={toolResults[entry.inner.block.id]}
                    onOpenFile={onOpenFile}
                    level={level}
                  />
                ) : entry.inner.kind === "thinking" ? (
                  <div className="thinking-block">{entry.inner.text}</div>
                ) : (
                  <Markdown onOpenFile={onOpenFile}>{entry.inner.text}</Markdown>
                )}
              </div>
            )}

            {entry.kind === "tool" && (
              <ToolBlock
                block={entry.block}
                result={toolResults[entry.block.id]}
                onOpenFile={onOpenFile}
                level={level}
                liveOutput={live?.toolId === entry.block.id ? live.path : null}
              />
            )}

            {entry.kind === "unknown" && (
              <pre className="tool-block">{JSON.stringify(entry.block, null, 2)}</pre>
            )}

            {entry.kind === "permission" && (
              <PermissionCard entry={entry} onDecide={onDecide} />
            )}

            {entry.kind === "notice" && (
              <div className="chat-notice" data-tone={entry.tone}>
                <span className="chat-notice-text">{entry.text}</span>
                {entry.action && (
                  <button
                    className="toggle-button chat-notice-action"
                    disabled={!noticeActionsReady}
                    title={
                      noticeActionsReady
                        ? "Restart this session. It resumes the same session id, so the transcript stays"
                        : "Finish or stop the current turn first"
                    }
                    onClick={() => onNoticeAction(entry.action as NoticeAction)}
                  >
                    {entry.action.label}
                  </button>
                )}
              </div>
            )}

            {entry.kind === "result" && (
              <div
                className="turn-result"
                data-error={entry.isError}
                data-superseded={entry.superseded ?? false}
              >
                <span>
                  {entry.isError
                    ? "error"
                    : entry.superseded
                      ? "paused, waiting on background work"
                      : "turn complete"}
                </span>
                {entry.origin && <span>resumed by {entry.origin}</span>}
                {entry.turns !== undefined && <span>{entry.turns} turns</span>}
                {/* The cost is a running total for the whole session, so
                    repeating it on a row the next turn overtook would show the
                    same figure twice for one exchange. */}
                {entry.costUsd !== undefined && !entry.superseded && (
                  <span>${entry.costUsd.toFixed(4)}</span>
                )}
                {entry.isError && entry.text && (
                  <div className="text" style={{ color: "var(--red)" }}>
                    {entry.text}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
    </>
  );
});

export const ChatPane = memo(function ChatPane({
  chatId,
  cwd,
  visible,
  front = visible,
  cold,
  resume,
  resumeFile,
  anchor,
  onSessionId,
  onOpenFile: onOpenAbsolute,
  onOpenFileAt,
  onRevealDir,
  onSystemMessage,
  onPhase,
  onStatus,
  onStats,
  permissionMode: defaultPermissionMode,
  model: defaultModelAlias,
  onModel,
  feedback: defaultFeedback,
  onFeedback,
  effort: defaultEffort,
  onEffort,
  initialDraft,
  pasteRequest = null,
  directRequests = NO_DIRECT,
  onHasDraft,
  fork = false,
}: ChatPaneProps) {
  const menu = useMenu();
  // One fact for every pane, like the editor's blame column: a tab behind must
  // not keep stamping after the tab in front turned stamps off.
  useSyncExternalStore(subscribeChatTimes, chatTimesVersion, chatTimesVersion);
  const timesOn = chatTimesShown();
  // One height for every pane, so a hidden tab is already the right size when
  // it comes to the front.
  const inputHeight = useSyncExternalStore(
    subscribeComposerHeight,
    composerHeight,
    composerHeight,
  );
  // The handle is above the box, so dragging up (a negative delta) grows it.
  const onComposerDrag = useCallback((delta: number) => resizeComposer(-delta), []);
  // Claude names files relative to where it runs (`src/lib/ipc.ts`), and the
  // opener reads from disk with no cwd of its own, so every link is made
  // absolute against this session's directory before it leaves the pane.
  const [home, setHome] = useState<string | null>(null);
  useEffect(() => {
    void homeDir().then(setHome).catch(() => {});
  }, []);
  /**
   * App's openers, read when a link is clicked. They change on every repo
   * switch, and anything memoised on them re-renders every message here.
   */
  const openersRef = useRef<LinkOpeners>({ openAbsolute: onOpenAbsolute });
  useEffect(() => {
    openersRef.current = {
      openAbsolute: onOpenAbsolute,
      openFileAt: onOpenFileAt,
      revealDir: onRevealDir,
    };
  }, [onOpenAbsolute, onOpenFileAt, onRevealDir]);
  const onOpenFile = useCallback(
    (path: string) => openersRef.current.openAbsolute(resolvePath(cwd, path, home)),
    [cwd, home],
  );
  // What the transcript's links resolve against and report to. Until the home
  // folder is known a `~/` path resolves to nothing useful, so links wait for it
  // rather than stat a wrong path and cache the miss.
  const linkActions = useMemo<LinkActions | null>(
    () => (home === null ? null : createLinkActions(cwd, home, openersRef)),
    [cwd, home],
  );
  const [items, setItems] = useState<ChatItem[]>([]);
  const [toolResults, setToolResults] = useState<Record<string, { text: string; isError: boolean }>>(
    {},
  );
  /**
   * What subagents' own calls returned, apart from the conversation's results.
   * They have their own cap, and a level that hides subagents does not
   * re-render the log for them.
   */
  const [subagentResults, setSubagentResults] = useState<typeof toolResults>({});
  /**
   * The log is showing a window around one record rather than the tail.
   *
   * Null is the normal case and the one every other part of this pane assumes:
   * new frames append to the end of what is on screen, and the end of what is on
   * screen is the end of the conversation. While this is set that stops being
   * true, which is why the banner it draws is not decoration — it is the only
   * thing telling you that the rows below are not the newest ones.
   */
  const [anchored, setAnchored] = useState<AnchoredView | null>(null);
  const [draft, setDraft] = useState(initialDraft ?? "");
  /** Images pasted into the composer, sent as content blocks alongside the text. */
  const [attachments, setAttachments] = useState<PendingImage[]>([]);
  /** Drops and pastes still being read into `attachments`; Send waits for them. */
  const [imageReads, setImageReads] = useState(0);
  const countReads = useCallback((delta: number) => setImageReads((reads) => reads + delta), []);
  const [running, setRunning] = useState(false);
  /** Read by a restart to know whether a turn needs picking back up after. */
  const runningRef = useRef(false);
  runningRef.current = running;
  // A turn that ended may have created the files its text named while they
  // did not exist yet; those mentions are plain text until asked again.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) refreshPathLinks();
    wasRunning.current = running;
  }, [running]);
  /**
   * The last turn stopped without closing: ESC, an API error, a dead stream.
   *
   * The transport says so and nothing else does. An interrupt leaves the process
   * alive and `running` false — the same shape a clean `end_turn` leaves behind —
   * so without this the dot on a tab you just cut off reads `done`, which is the
   * one thing it is not. Cleared when a turn next starts, so it describes the
   * newest turn rather than accumulating.
   */
  const [cutOff, setCutOff] = useState(false);
  const [alive, setAlive] = useState(false);
  /**
   * `alive`, for code that outlives the render it started in.
   *
   * A strip pick waits on the CLI's answer, and the process can exit or the
   * pane unmount before it comes. The `alive` in that closure is from the
   * click, so a fallback respawn gated on it brings back a session that has
   * just ended. Written where the state is set, not during render: an exit
   * rejects the pending requests in the same task, before React renders again.
   */
  const aliveRef = useRef(false);
  const markAlive = useCallback((value: boolean) => {
    aliveRef.current = value;
    setAlive(value);
  }, []);
  // A pane that is gone answers for nothing, a respawn least of all.
  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    [],
  );
  /**
   * Whether this pane has earned its process.
   *
   * A cold-restored pane spawns nothing and reads no transcript until it is
   * first shown, and this latch only ever goes false -> true. Deriving it from
   * `visible` instead would re-run the mount effect on every hide/show — whose
   * cleanup retires and detaches the live instance, and whose re-run wipes and
   * re-hydrates the transcript.
   */
  const [warmed, setWarmed] = useState(!cold);
  const [permissionMode, setPermissionMode] = useState<string>(defaultPermissionMode);
  /** Tools the user chose to always allow, for this pane's lifetime. */
  const alwaysAllowRef = useRef<Set<string>>(new Set());
  /**
   * Mode the live process was actually spawned with.
   *
   * `permissionMode` used to sit in `start`'s dependencies, so picking a mode
   * tore down the child and wiped the transcript on the spot — the opposite of
   * the control's own "applies on restart" tooltip.
   */
  const permissionModeRef = useRef(defaultPermissionMode);
  const [spawnedPermissionMode, setSpawnedPermissionMode] = useState(defaultPermissionMode);
  /**
   * The mode the transcript has already announced.
   *
   * The CLI restates the mode on `init` and on every change, including changes
   * this pane asked for, so without a record of what was already said an
   * accepted pick would print twice and a spawn would print once for nothing.
   */
  const noticedModeRef = useRef(defaultPermissionMode);
  /**
   * Chosen `--model` alias, and the one the live process actually got.
   *
   * Held in a ref for the same reason as the permission mode: the alias arms the
   * next restart instead of tearing down the running child.
   */
  const [modelAlias, setModelAlias] = useState<string>(defaultModelAlias);
  const modelAliasRef = useRef(defaultModelAlias);
  const [spawnedModelAlias, setSpawnedModelAlias] = useState(defaultModelAlias);
  /**
   * Chosen feedback level. Only one, unlike model and effort: every part of a
   * level is a decision about frames already received, since subagent text is
   * forwarded at every level (`FEEDBACK_ARGS`), so nothing waits on a spawn.
   */
  const [level, setLevel] = useState<FeedbackLevel>(defaultFeedback);
  /** Chosen thinking effort, and the one the live process runs at. */
  const [effort, setEffort] = useState<EffortLevel>(defaultEffort);
  const effortRef = useRef(defaultEffort);
  const [spawnedEffort, setSpawnedEffort] = useState<EffortLevel>(defaultEffort);
  /** Counts effort picks, so an answer to a pick since replaced says nothing. */
  const effortPickRef = useRef(0);
  const [sessionId, setSessionId] = useState<string | null>(resume);
  const [costUsd, setCostUsd] = useState<number | null>(null);
  const [model, setModel] = useState<string | null>(null);
  /**
   * What the transport is doing right now, in plain technical terms.
   *
   * A cold pane rests at "not started" so the status bar says why nothing is
   * moving; the first spawn overwrites it the same way it overwrites "idle".
   */
  const [phase, setPhase] = useState(cold ? "not started" : "idle");
  /** The tool call whose result the CLI is still waiting on. */
  const [pendingTool, setPendingTool] = useState<PendingTool | null>(null);
  /** What the /proc probe says is executing under the CLI right now. */
  const [toolActivity, setToolActivity] = useState<string | null>(null);
  /** The file that process is writing its output to, when it is a file. */
  const [toolOutput, setToolOutput] = useState<string | null>(null);
  /** Every process the probe sees running for this turn, newest first. */
  const [toolProcesses, setToolProcesses] = useState<ProbeProcess[]>([]);
  /** Last command the probe reported, so only its transitions are logged. */
  const probeCommandRef = useRef<string | null>(null);
  /** Accumulates input_json_delta while the model types a tool call. */
  const partialToolRef = useRef<{ name: string; json: string } | null>(null);
  /**
   * The row of the last `result` frame, while nothing has happened since.
   *
   * Held so a turn that starts without the user asking for one can go back and
   * correct it. A background agent reporting in makes the CLI re-invoke itself,
   * which ends the first turn for real — same `subtype`, same `stop_reason`, same
   * `terminal_reason` as any final result — and then simply keeps going. The
   * premature "turn complete" is only visible from the far side of it.
   *
   * Cleared when the user sends, so an ordinary next turn never rewrites the
   * result of the previous one.
   */
  const closedTurnKeyRef = useRef<string | null>(null);
  /**
   * A message went to the CLI while a turn was running.
   *
   * The CLI queues it. At a tool boundary it is folded into the running turn;
   * with none left it is answered in a turn of its own, after the first one
   * has reported its `result`. The wire does not say which it will be: no user
   * frame is echoed and `queued_turn_count` reads 0 on that result (measured on
   * 2.1.322). So the result that follows such a send is not taken as having
   * closed nothing, whatever starts next: that turn was asked for.
   *
   * A flag and not a count: several messages queued behind one turn are
   * answered together in a single turn (same measurement), so one result is
   * all there is to let through. If the message was folded in after all, the
   * cost is a later pause that goes unlabelled, not a wrong label.
   */
  const sentMidTurnRef = useRef(false);
  // Settled `assistant` frames carry thinking blocks with `thinking: ""` — the
  // text only ever arrives as stream deltas, so it is buffered by block index
  // here and grafted back on when the frame lands.
  const thinkingTextRef = useRef<Map<number, string>>(new Map());
  /** When the current turn started, for the elapsed counter. */
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null);
  /** Window the next request will carry, from the newest assistant usage block. */
  const [contextTokens, setContextTokens] = useState(0);
  /**
   * The CLI's own answer to `initialize`: its slash-command catalog, model
   * list, agents and account. Null until the request lands, which is the only
   * state the composer menu and the panels have to tolerate.
   */
  const [catalog, setCatalog] = useState<InitializeResult | null>(null);
  /** Caret offset in the composer, which is what decides whether a menu opens. */
  const [caret, setCaret] = useState(0);
  /** Mirrors for a drop, whose stat resolves after renders this closure missed. */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const caretRef = useRef(caret);
  caretRef.current = caret;
  /** Highlighted row in the autocomplete popup. */
  const [menuCursor, setMenuCursor] = useState(0);
  /** Results for an `@` mention, from mangouste's own file index. */
  const [fileMatches, setFileMatches] = useState<string[]>([]);

  // A running `claude` reads plugins at start and again only on request, so a
  // change made in Settings reaches it through `reload_plugins`. The reply's
  // commands replace the catalog's, which is what the `/` menu lists.
  useEffect(() => {
    if (!alive) return;
    const unlisten = onPluginsChanged(() => {
      void controlReloadPlugins(chatId)
        .then((result) => {
          logDebug(chatId, "control", `reload_plugins · ${result.commands.length} commands`);
          setCatalog((current) => current && { ...current, commands: result.commands });
        })
        .catch((e: unknown) => logDebug(chatId, "control", `reload_plugins failed: ${String(e)}`));
    });
    return () => void unlisten.then((stop) => stop());
  }, [alive, chatId]);

  /** Spawn this pane is currently bound to; events from older spawns are dropped. */
  const instanceRef = useRef<number | null>(null);
  /** In-flight start, so teardown can stop exactly the spawn it created. */
  const startRef = useRef<Promise<number | null>>(Promise.resolve(null));
  /**
   * Spawns this pane has deliberately killed.
   *
   * A stopped process emits its exit event asynchronously, and that can land
   * while `instanceRef` still points at it — before the replacement's start
   * resolves. Without this the pane reports "claude exited" for a process it
   * killed on purpose.
   */
  const retiredRef = useRef<Set<number>>(new Set());
  /**
   * Bumped on every `start()`.
   *
   * The effect is invoked twice under StrictMode and re-runs on every restart,
   * so without this both async hydrations prepend and the whole transcript is
   * rendered twice, with colliding React keys.
   */
  const startGenerationRef = useRef(0);
  const paneRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  /** The log's content, sized by what is in it; the thing the scroll pin watches. */
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const stickyRef = useRef(true);
  /** Where the log was last seen scrolled to: tells a scroll up from a growth. */
  const lastScrollTopRef = useRef(0);
  /**
   * Pin the log to its tail, or let it go.
   *
   * The browser's scroll anchoring is switched off while pinned. Anchoring holds
   * whichever row sits at the top of the viewport still when rows around it
   * grow; with the log at its tail that means every card `verbose` opens below
   * that row pushes the bottom away, and the scroll event the adjustment raises
   * reads as the user scrolling up, which unpins before the observer below can
   * re-pin. Reading history is the opposite case, and there anchoring is
   * exactly what keeps the row being read in place while the rows above it
   * open — so it comes back the moment the log is unpinned.
   */
  const setSticky = useCallback((sticky: boolean) => {
    stickyRef.current = sticky;
    const log = logRef.current;
    // Empty string defers to the stylesheet, which is where `none` lives.
    if (log) log.style.overflowAnchor = sticky ? "" : "auto";
  }, []);
  const sequenceRef = useRef(0);
  const nextKey = () => `item-${sequenceRef.current++}`;

  /**
   * Latest resume target, read at spawn time rather than closed over.
   *
   * When the CLI announces the uuid for a fresh session, App writes it back
   * into `resume` — and if that changed `spawn`'s identity, the mount effect
   * would tear the pane down mid-turn: the cleanup retired the live instance,
   * the respawn wiped the transcript, and claude_start re-attached to the very
   * instance that was just retired, so every later frame was dropped.
   */
  const resumeRef = useRef(resume);
  const resumeFileRef = useRef(resumeFile);
  const forkRef = useRef(fork);
  /**
   * The account the live process was spawned under, from the backend.
   *
   * A child's `CLAUDE_CONFIG_DIR` is fixed at spawn, so a session that hit one
   * account's limit stays on it after a switch. The next message checks this
   * against the account in effect and respawns onto it first. Null from an
   * older backend that does not report it, which leaves the check off.
   */
  const spawnedAccountRef = useRef<string | null>(null);
  /** A typed send is waiting on the account check; a second Enter is ignored. */
  const followingAccountRef = useRef(false);
  /** Read at spawn time, so a pane warming up honours a request made while cold. */
  const anchorRef = useRef(anchor);
  /** Mirror of `anchored`, for the effects that must not depend on it. */
  const anchoredRef = useRef<AnchoredView | null>(null);
  /** Token of the request already served; requests are applied once each. */
  const appliedAnchorRef = useRef(0);
  /** Latest callbacks, so the frame handler and its subscriptions stay stable. */
  const onSessionIdRef = useRef(onSessionId);
  const onSystemMessageRef = useRef(onSystemMessage);
  const onHasDraftRef = useRef(onHasDraft);
  /** Read by a pass over the direct requests, which can outlast this render. */
  const directRequestsRef = useRef(directRequests);
  useEffect(() => {
    resumeRef.current = resume;
    resumeFileRef.current = resumeFile;
    forkRef.current = fork;
    anchorRef.current = anchor;
    anchoredRef.current = anchored;
    onSessionIdRef.current = onSessionId;
    onSystemMessageRef.current = onSystemMessage;
    onHasDraftRef.current = onHasDraft;
    directRequestsRef.current = directRequests;
  });
  const hasDraft = draft.trim() !== "" || attachments.length > 0 || imageReads > 0;
  useEffect(() => {
    if (!hasDraft) return;
    onHasDraftRef.current?.(chatId, true);
    return () => onHasDraftRef.current?.(chatId, false);
  }, [chatId, hasDraft]);
  /*
   * The mount-time snapshot in permissionModeRef/modelAliasRef is fine for a
   * warm pane — it spawns immediately. A cold pane can sit for minutes while a
   * pick in another pane moves App's defaults, and its eventual first spawn
   * must use the defaults of now, not of boot. Sync only while no spawn has
   * ever been asked for: past that point this is exactly the
   * teardown-on-mode-change bug described above permissionModeRef, and it would
   * clobber a mode the user armed in this pane's own strip. State moves with
   * the refs, or the mode switches would highlight a choice the spawn ignores.
   * This effect sits above the mount effect, so on the commit that warms the
   * latch it still runs before the first start().
   */
  useEffect(() => {
    if (startGenerationRef.current !== 0) return;
    permissionModeRef.current = defaultPermissionMode;
    setPermissionMode(defaultPermissionMode);
    setSpawnedPermissionMode(defaultPermissionMode);
    modelAliasRef.current = defaultModelAlias;
    setModelAlias(defaultModelAlias);
    setSpawnedModelAlias(defaultModelAlias);
    setLevel(defaultFeedback);
    effortRef.current = defaultEffort;
    setEffort(defaultEffort);
    setSpawnedEffort(defaultEffort);
  }, [defaultPermissionMode, defaultModelAlias, defaultFeedback, defaultEffort]);
  /** Mirrors `sessionId` state for the stable frame handler. */
  const sessionIdRef = useRef<string | null>(resume);

  const appendItem = useCallback((item: ChatItem) => {
    setItems((current) => {
      // Stamped here rather than at each call site, so a new kind of live item
      // cannot forget to. An item that already knows its own time keeps it.
      return trimItems([...current, { atMs: Date.now(), ...item }], ITEM_BUDGET);
    });
  }, []);

  // Report the phase upward whenever it moves, but only for the front tab.
  useEffect(() => {
    onPhase(pendingTool ? `${phase} · ${pendingTool.name}` : phase);
  }, [onPhase, phase, pendingTool]);

  // Phase moves are the debug log's skeleton: they bound every silence.
  useEffect(() => {
    logDebug(chatId, "phase", phase);
  }, [chatId, phase]);

  /**
   * Render stored transcript history into the log.
   *
   * Two shapes, because there are two questions. `view` null reads the tail —
   * "show me this session" — and *prepends* it, so a frame that arrived while
   * the read was in flight stays where it landed. `view` set reads a window
   * around one record — "show me this moment in it" — and replaces the log,
   * because a window has a defined end and appending the tail to it would claim
   * the two were contiguous when there may be a thousand records between them.
   *
   * The replacing form drops anything that streamed in before it. That is worth
   * saying out loud rather than working around: the rows are still on disk, and
   * the banner's "latest" re-reads them. Working around it would mean tracking
   * provenance per item, and the case is a search hit clicked while the same
   * session happens to be mid-turn.
   *
   * One kind of row is on no disk: a permission or question card nobody has
   * answered. It exists only in this list, the CLI is blocked until it is
   * answered, and nothing short of a respawn would bring it back. Those are
   * carried across a replace, after the history, where a live prompt belongs.
   */
  const loadHistory = useCallback(
    async (
      generation: number,
      view: { offset: number; before: number; after: number } | null,
      /**
       * Replace the log rather than prepend to it. Always true for a window, and
       * true for the tail only when leaving one.
       *
       * Passed in rather than read from `anchoredRef` here, because "here" is
       * after an await: by then a `setAnchored` from the same click has almost
       * certainly rendered, and "almost certainly" is not a basis for deciding
       * whether to throw away the rows on screen.
       */
      replace = false,
    ) => {
      const path = resumeFileRef.current;
      if (!path) return;
      try {
        if (view === null) {
          const records = await readSessionTranscript(path, HISTORY_LIMIT);
          if (generation !== startGenerationRef.current) return;
          const { items: history, toolResults: results } = hydrate(records, generation);
          if (replace) {
            // Leaving a window: back to the tail, and back to following it.
            setSticky(true);
            setAnchored(null);
            setItems((current) => [...history, ...openAsks(current)]);
            setToolResults(results);
            return;
          }
          if (history.length === 0) return;
          setItems((current) => [...history, ...current]);
          setToolResults((current) => ({ ...results, ...current }));
          return;
        }
        const window = await readSessionWindow(path, view.offset, view.before, view.after);
        // A window always replaces: it has a defined end, and appending the tail
        // to it would claim the two were contiguous.
        if (generation !== startGenerationRef.current) return;
        const {
          items: history,
          toolResults: results,
          anchorKey,
        } = hydrate(window.entries, generation, window.anchor);
        // Before the commit, or the resize observer re-pins to the bottom on the
        // same frame the window lands and the scroll below fights it.
        setSticky(false);
        setItems((current) => [...history, ...openAsks(current)]);
        setToolResults(results);
        setAnchored({
          offset: view.offset,
          before: view.before,
          after: view.after,
          key: anchorKey,
          atStart: window.atStart,
          atEnd: window.atEnd,
        });
      } catch (e) {
        if (generation !== startGenerationRef.current) return;
        // Surfaced rather than swallowed: a silent catch here is what made the
        // blank-on-resume bug invisible.
        onSystemMessageRef.current(`Could not load transcript history: ${e}`);
      }
    },
    [setSticky],
  );

  /** An undecided prompt is the one state that needs a human right now. */
  const awaitingPermission = useMemo(
    () => items.some((item) => item.kind === "permission" && item.decided === null),
    [items],
  );

  const coarseStatus = useMemo(() => {
    if (awaitingPermission) return "awaiting" as const;
    if (running) return "active" as const;
    // `alive` is false before the first start resolves as well as after an exit,
    // so a pane that has not spawned yet must not read as a dead one. "not
    // started" is the cold pane's resting phase and belongs to the same family.
    if (!alive) {
      return phase === "idle" ||
        phase === "not started" ||
        phase === "attaching" ||
        phase === "starting claude"
        ? ("idle" as const)
        : ("interrupted" as const);
    }
    // A cut turn outranks "finished": the process being alive says the pane can
    // still be typed into, not that the last turn ran to its end.
    if (cutOff) return "interrupted" as const;
    return "finished" as const;
  }, [awaitingPermission, running, alive, phase, cutOff]);

  useEffect(() => {
    onStatus(coarseStatus);
  }, [onStatus, coarseStatus]);

  /**
   * Time parked on a human is not time the agent spent working, so it is
   * subtracted from the elapsed counter when the last ask is answered. The
   * spinner is hidden for the duration as well — a counter ticking up while
   * nothing is running claims work that is not happening.
   */
  const blockedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (awaitingPermission) {
      // Overlapping asks share one window: first ask in, last decision out.
      if (blockedAtRef.current === null) blockedAtRef.current = Date.now();
      return;
    }
    const blockedAt = blockedAtRef.current;
    if (blockedAt === null) return;
    blockedAtRef.current = null;
    const blockedMs = Date.now() - blockedAt;
    setTurnStartedAt((at) => (at === null ? at : at + blockedMs));
    setPendingTool((tool) =>
      tool === null || tool.startedAt === null
        ? tool
        : { ...tool, startedAt: tool.startedAt + blockedMs },
    );
  }, [awaitingPermission]);

  /* ---------- process lifecycle ---------- */

  /**
   * Bring this pane's process up and bind to it.
   *
   * `mode: "attach"` binds to the live process the backend already holds under
   * this chat id and only spawns when there is none, so a real remount — a
   * window reload, a restart — comes back to the same session. Tab and repo
   * switches are free for a different reason: nothing unmounts for them, so
   * this never runs.
   * `mode: "restart"` always kills and respawns, for the restart control and for
   * applying a changed permission mode.
   */
  const spawn = useCallback(
    async (mode: "attach" | "restart") => {
    // A restart that cuts a turn off reads the transcript once the old process
    // has left: until then it is still writing the end of that turn, and the
    // marker that says it was interrupted comes last of all.
    const cutsTurn = mode === "restart" && runningRef.current;
    setItems([]);
    setToolResults({});
    setSubagentResults({});
    // A fresh process has no turn behind it, cut off or otherwise.
    setCutOff(false);
    // Nor a tool in flight. The outgoing instance is retired below, so the
    // `result` and exit frames that would clear these are filtered out, and a
    // restart mid-tool left "ready · Bash" on the bar and the dead call, its
    // clock and its process tree on the next turn's spinner.
    setPendingTool(null);
    setToolActivity(null);
    setToolOutput(null);
    setToolProcesses([]);
    setTurnStartedAt(null);
    partialToolRef.current = null;
    thinkingTextRef.current = new Map();
    sentMidTurnRef.current = false;
    setCostUsd(null);
    setModel(null);
    setContextTokens(0);
    // Whatever was asked of the outgoing process will never be answered.
    abortControl(chatId, "chat restarted");
    setCatalog(null);
    const generation = (startGenerationRef.current += 1);
    const resumeTarget = resumeRef.current;
    const resumeFilePath = resumeFileRef.current;

    // Anything currently attached is about to be replaced by claude_start.
    if (instanceRef.current !== null) retiredRef.current.add(instanceRef.current);

    // Render the stored transcript first so a resumed session is not a blank
    // pane while the process boots. This needs the transcript PATH — passing the
    // session uuid here silently resolved to a non-existent relative file.
    //
    // A request that arrived while this pane was cold is honoured here rather
    // than dropped: clicking a search match on a restored tab is exactly the
    // case where the pane has never been shown and the spawn is the first read.
    const request = anchorRef.current;
    setAnchored(null);
    const readHistory = () => {
      if (!resumeFilePath) return;
      if (request && request.offset !== null) {
        appliedAnchorRef.current = request.token;
        void loadHistory(generation, {
          offset: request.offset,
          before: WINDOW_RECORDS,
          after: WINDOW_RECORDS,
        });
      } else {
        void loadHistory(generation, null);
      }
    };
    if (!cutsTurn) readHistory();

    setPhase(resumeTarget ? "attaching" : "starting claude");
    const spawnMode = permissionModeRef.current;
    setSpawnedPermissionMode(spawnMode);
    // The new process announces this mode on `init`; it is not news.
    noticedModeRef.current = spawnMode;
    const spawnModelAlias = modelAliasRef.current;
    setSpawnedModelAlias(spawnModelAlias);
    const spawnEffort = effortRef.current;
    setSpawnedEffort(spawnEffort);
    const options = {
      chatId,
      cwd,
      resume: resumeTarget,
      permissionMode: spawnMode,
      model: modelArg(spawnModelAlias),
      extraArgs: [
        ...FEEDBACK_ARGS,
        ...effortArgs(spawnEffort),
        ...(resumeTarget && forkRef.current ? ["--fork-session"] : []),
      ],
      debug: cliDebugEnabled(),
    };
    const attach = mode === "attach" ? claudeStart : claudeRestart;
    const pending = attach(options)
      .then((status) => {
        // A newer start() already owns this pane; leave its bindings alone.
        if (generation !== startGenerationRef.current) return status.instance;
        instanceRef.current = status.instance;
        spawnedAccountRef.current = status.account || null;
        // Attaching can hand back an instance a previous teardown retired —
        // it is live again, and must not be filtered by isCurrent forever.
        retiredRef.current.delete(status.instance);
        markAlive(status.alive);
        setPhase(status.running ? "receiving" : "ready");
        if (status.running) setTurnStartedAt(Date.now());
        // A turn already in flight in the backend is still running. Without this
        // an attached pane offers an input box for a session mid-answer.
        setRunning(status.running);
        // The live process may predate this pane, so the mode it was actually
        // spawned with is the backend's answer, not our local guess.
        if (status.permissionMode) {
          setSpawnedPermissionMode(status.permissionMode);
          noticedModeRef.current = status.permissionMode;
        }
        // Announce the client and read back its catalog. Optional on the wire
        // and safe on an attach — a process that is already initialized answers
        // with its current state instead of re-running session setup — so both
        // paths take it. Failure only costs the autocomplete menu its CLI half.
        void controlInitialize(chatId)
          .then((result) => {
            if (generation !== startGenerationRef.current) return;
            setCatalog(result);
            logDebug(chatId, "control", `initialize · ${result.commands.length} commands`, result);
          })
          .catch((e: unknown) => {
            if (generation !== startGenerationRef.current) return;
            logDebug(chatId, "control", `initialize failed: ${String(e)}`);
          });
        if (status.attached) {
          onSystemMessageRef.current(`attached to a running session (pid ${status.pid ?? "?"})`);
        }
        // Prompts raised while nothing was watching. Carried in the reply rather
        // than broadcast, so they land exactly once, here.
        for (const request of status.pendingPermissions ?? []) {
          if (alwaysAllowRef.current.has(request.toolName)) {
            void permissionRespond(request.id, "allow");
            continue;
          }
          appendItem({ kind: "permission", key: nextKey(), request, decided: null });
        }
        return status.instance;
      })
      .catch((e) => {
        if (generation !== startGenerationRef.current) return null;
        markAlive(false);
        // The turn the old process was running died with it.
        setRunning(false);
        setPhase("failed to start");
        onSystemMessageRef.current(`Failed to start claude: ${e}`);
        return null;
      });
    startRef.current = pending;
    await pending;
    if (cutsTurn) readHistory();
    // `permissionMode` and `resume` are deliberately absent from the deps: both
    // are read through refs at spawn time, so changing them never tears down the
    // live process — the mode arms the next restart, and the resume write-back
    // (null -> uuid, from this pane's own onSessionId) is already attached.
    },
    [chatId, cwd, appendItem, loadHistory, markAlive],
  );

  const start = useCallback(() => spawn("attach"), [spawn]);
  /**
   * On a pane that never spawned, restart IS the first start: there is no
   * process to kill, so warming the latch lets the mount effect run the one
   * attach. Calling spawn("restart") here instead would race the visibility
   * flip — restart spawns generation N, the flip spawns N+1, and the pane is
   * wiped and re-hydrated twice for one intent.
   */
  const restart = useCallback(() => {
    if (!warmed) {
      setWarmed(true);
      return Promise.resolve();
    }
    return spawn("restart");
  }, [spawn, warmed]);

  useEffect(() => {
    // A cold pane owes nothing yet: no spawn, no transcript read — and no
    // cleanup, or unmounting a never-shown pane would resolve a pending it
    // never created and detach a process it never started. The latch flipping
    // true re-runs this effect, and that one run is the fresh-mount path.
    if (!warmed) return;
    void start();
    const pending = startRef.current;
    return () => {
      // Whatever this start still has to say is for a pane that is gone. Closing
      // the tab cancels a start that is waiting, and the refusal is no failure.
      startGenerationRef.current += 1;
      // Detach, never kill. A pane unmounts for reasons that have nothing to do
      // with the user being finished — window close, a remount — and the backend
      // keeps the process running for all of them. Closing the tab is the one
      // teardown that does mean "done", and App's closeTab kills it there.
      //
      // Still retire the instance so late frames from it are dropped by this
      // teardown's own listeners rather than rendered into a replacement pane.
      void pending.then((instance) => {
        if (instance === null) return;
        retiredRef.current.add(instance);
        void claudeDetach(chatId);
      });
    };
  }, [start, chatId, warmed]);

  // First show is what pays for the process. The latch is also warmed when the
  // parent stops calling the pane cold — App drops a tab from its cold set the
  // moment it becomes active, and that prop can land before `visible` does.
  // Both firing in one commit is fine: setting an already-true latch is a no-op,
  // so there is still exactly one spawn.
  useEffect(() => {
    if (visible || !cold) setWarmed(true);
  }, [visible, cold]);

  /* ---------- frame handling ---------- */

  // Everything mutable is read through refs, so this callback — and the Tauri
  // subscriptions hanging off it — keeps one identity for the pane's lifetime.
  // When it depended on the `onSessionId` prop and `sessionId` state, every App
  // render re-ran the subscription effect, and frames arriving in the async
  // unsubscribe/resubscribe gap were silently dropped.
  const handleFrame = useCallback(
    (frame: ClaudeFrame) => {
      // Everything the transport says lands in the debug log, deltas included;
      // consecutive identical stream events coalesce in the store.
      logDebug(chatId, frame.type === "stream_event" ? "stream" : "frame", frameLabel(frame), frame);
      // An answer to one of this pane's control requests is not conversation:
      // the control channel resolves the promise waiting on it and nothing
      // downstream needs to see the frame.
      if (resolveControlResponse(chatId, frame)) return;
      if (frame.session_id && frame.session_id !== sessionIdRef.current) {
        const resumeTarget = resumeRef.current;
        // A resume that lands on a different id means the CLI could not reopen
        // the transcript and silently started a new one. Worth saying out loud.
        // A fork lands on a new id by design.
        if (
          resumeTarget &&
          !forkRef.current &&
          frame.session_id !== resumeTarget &&
          sessionIdRef.current === resumeTarget
        ) {
          onSystemMessageRef.current(`Resume of ${resumeTarget.slice(0, 8)} failed; started new session ${frame.session_id.slice(0, 8)}.`);
        }
        sessionIdRef.current = frame.session_id;
        setSessionId(frame.session_id);
        onSessionIdRef.current(frame.session_id);
      }

      switch (frame.type) {
        case "system":
          if (frame.subtype === "init") {
            onSystemMessageRef.current(`session ${String(frame.session_id ?? "").slice(0, 8)} · ${cwd}`);
          }
          // The CLI announces the mode it is actually running under — on `init`,
          // and again in a `status` frame every time it moves. It moves without
          // being asked by this pane: an approved plan drops the session back to
          // `default`, and a terminal attached to the same process can set it
          // too. Without this the strip keeps showing the mode we last picked,
          // which is the stale half of "switching modes does nothing".
          if (typeof frame.permissionMode === "string" && frame.permissionMode) {
            const announced = frame.permissionMode;
            permissionModeRef.current = announced;
            setPermissionMode(announced);
            setSpawnedPermissionMode(announced);
            if (noticedModeRef.current !== announced) {
              // Only the moves nobody in this pane asked for reach here with
              // something new to say: a pick of our own records itself when its
              // control request comes back, and a spawn records its own mode.
              noticedModeRef.current = announced;
              appendItem({
                kind: "notice",
                key: nextKey(),
                text: `permission mode: ${modeLabel(announced)}, changed by the session.`,
                tone: "info",
              });
            }
          }
          return;

        case "assistant": {
          // Forwarded from inside a subagent, not said by this conversation.
          //
          // Taken before anything below touches the pane's state: a fan-out's
          // frames carry their own model, their own usage and no tool call, so
          // letting them through would reset the spinner mid-tool, overwrite the
          // context count with a subagent's, and print the subagent's answer as
          // if the main turn had given it.
          if (typeof frame.parent_tool_use_id === "string") {
            const nested = blocksOf(frame);
            for (const block of nested) {
              if (isThinking(block) && block.thinking) {
                rememberThinking(block.signature, block.thinking);
              }
            }
            if (nested.length > 0) {
              appendItem({
                kind: "subagent",
                key: nextKey(),
                parentId: frame.parent_tool_use_id,
                blocks: nested,
              });
            }
            return;
          }
          // A turn starting with no user input behind it means the result before
          // it closed nothing. Correcting the row is the only honest option: the
          // frame that wrote it was, on the wire, a completed turn.
          const premature = closedTurnKeyRef.current;
          if (premature !== null) {
            closedTurnKeyRef.current = null;
            setItems((current) =>
              current.map((item) =>
                item.kind === "result" && item.key === premature
                  ? { ...item, superseded: true }
                  : item,
              ),
            );
          }
          setRunning(true);
          setCutOff(false);
          // A tool_use block means the CLI now waits on that tool; nothing else
          // is written to the transcript until it returns, which is exactly the
          // silence that looks like a hang. Execution starts at this settled
          // frame, so the per-tool clock starts here too.
          const toolUses = blocksOf(frame).filter(isToolUse);
          const toolUse = toolUses[0];
          partialToolRef.current = null;
          setPhase(toolUse ? "running tool" : "receiving");
          setPendingTool(
            toolUse
              ? {
                  name:
                    toolUses.length > 1
                      ? `${toolUse.name} +${toolUses.length - 1}`
                      : toolUse.name,
                  detail: spinnerDetail(toolUse.name, toolUse.input),
                  startedAt: Date.now(),
                }
              : null,
          );
          if (frame.message?.model) setModel(frame.message.model);
          const usage = frame.message?.usage;
          if (usage) {
            // Context occupancy = everything that call carried, cache included.
            setContextTokens(
              (usage.input_tokens ?? 0) +
                (usage.cache_read_input_tokens ?? 0) +
                (usage.cache_creation_input_tokens ?? 0) +
                (usage.output_tokens ?? 0),
            );
          }
          // Stream indices count across a whole API message, but the CLI can
          // split that message into several `assistant` frames whose block
          // arrays each restart at 0 — so buffered thinking is consumed in
          // index order rather than matched by position.
          const buffered = thinkingTextRef.current;
          const pending = [...buffered.keys()].sort((a, b) => a - b);
          const blocks = blocksOf(frame).map((block) => {
            if (!isThinking(block) || block.thinking) return block;
            const index = pending.shift();
            if (index === undefined) return block;
            const streamed = buffered.get(index) ?? "";
            buffered.delete(index);
            return streamed ? { ...block, thinking: streamed } : block;
          });
          // Kept the moment it is complete, because this is the last time it
          // exists: the record written from this frame has the signature and an
          // empty string, so a reload of this very session would otherwise show
          // the tool calls with the reasoning between them gone.
          for (const block of blocks) {
            if (isThinking(block) && block.thinking) {
              rememberThinking(block.signature, block.thinking);
            }
          }
          if (blocks.length > 0) {
            appendItem({ kind: "assistant", key: nextKey(), blocks });
          }
          return;
        }

        case "user": {
          // User frames echoed by the CLI carry tool results, not typed input.
          const blocks = blocksOf(frame);
          const results = blocks.filter(isToolResult);
          // A subagent's own results are forwarded down the same pipe. They fill
          // in the nested rows, keyed by tool_use id like the rest, but they are
          // not this turn's news: clearing the spinner here would announce that
          // the main thread's tool had returned because someone else's did.
          if (typeof frame.parent_tool_use_id === "string") {
            if (results.length > 0) {
              setSubagentResults((current) =>
                mergeToolResults(current, results, MAX_SUBAGENT_RESULTS),
              );
            }
            return;
          }
          if (results.length > 0) {
            setPhase("receiving");
            setPendingTool(null);
            setToolActivity(null);
            setToolOutput(null);
            setToolProcesses([]);
            setToolResults((current) => mergeToolResults(current, results, MAX_TOOL_RESULTS));
          }
          return;
        }

        case "result": {
          setRunning(false);
          // `success` is the only subtype that means the turn closed on its own.
          // Everything else — an ESC, a dropped stream, an API error, the turn
          // cap — is a turn that stopped mid-flight.
          setCutOff(frame.subtype !== "success");
          setPhase("ready");
          setPendingTool(null);
          setToolActivity(null);
          setToolOutput(null);
          setToolProcesses([]);
          partialToolRef.current = null;
          setTurnStartedAt(null);
          thinkingTextRef.current = new Map();
          if (typeof frame.total_cost_usd === "number") setCostUsd(frame.total_cost_usd);
          const origin = frame.origin as { kind?: string } | null | undefined;
          const resultKey = nextKey();
          closedTurnKeyRef.current = sentMidTurnRef.current ? null : resultKey;
          sentMidTurnRef.current = false;
          appendItem({
            kind: "result",
            key: resultKey,
            text: frame.result ?? frame.subtype ?? "done",
            costUsd: frame.total_cost_usd,
            turns: frame.num_turns,
            isError: Boolean(frame.is_error),
            origin: typeof origin?.kind === "string" ? origin.kind : null,
          });
          return;
        }

        case "stream_event": {
          // Deltas drive the spinner only; the settled `assistant` frame still
          // carries everything rendered into the transcript.
          if (frame.parent_tool_use_id) return; // Subagent internals.
          const event = frame.event as
            | {
                type?: string;
                index?: number;
                content_block?: { type?: string; name?: string };
                delta?: Record<string, unknown>;
              }
            | undefined;
          if (!event) return;
          if (event.type === "message_start") {
            // The model has started answering, so a turn is in flight whoever
            // started it: a message queued behind the last turn, or the CLI on
            // its own after a background task. Nothing else announces either
            // (result, init, status, then this, on 2.1.322), and the settled
            // frame that used to raise the flag is a whole thinking block
            // away. Until it landed the pane read as idle: no stop button,
            // Escape unbound, the tab marked finished.
            setRunning(true);
            setTurnStartedAt((at) => at ?? Date.now());
            return;
          }
          if (event.type === "content_block_start") {
            if (event.content_block?.type === "thinking" && typeof event.index === "number") {
              thinkingTextRef.current.set(event.index, "");
            }
            if (
              event.content_block?.type === "tool_use" &&
              typeof event.content_block.name === "string"
            ) {
              partialToolRef.current = { name: event.content_block.name, json: "" };
              setPhase("preparing tool");
              setPendingTool({
                name: event.content_block.name,
                detail: null,
                startedAt: null,
              });
            }
            return;
          }
          if (event.type !== "content_block_delta") return;
          const delta = event.delta ?? {};
          if (delta.type === "thinking_delta") {
            setPhase("thinking");
            if (typeof delta.thinking === "string" && typeof event.index === "number") {
              const buffered = thinkingTextRef.current.get(event.index) ?? "";
              thinkingTextRef.current.set(event.index, buffered + delta.thinking);
            }
          } else if (delta.type === "text_delta") {
            setPhase("writing");
          } else if (
            delta.type === "input_json_delta" &&
            typeof delta.partial_json === "string"
          ) {
            const partial = partialToolRef.current;
            if (!partial) return;
            partial.json += delta.partial_json;
            const preview = previewFromPartialJson(partial.json);
            if (preview) {
              // Functional update so an unchanged preview never re-renders.
              setPendingTool((current) =>
                current && current.detail === preview
                  ? current
                  : { name: partial.name, detail: preview, startedAt: current?.startedAt ?? null },
              );
            }
          }
          return;
        }

        default:
          // Unknown future frame types are ignored rather than rendered
          // half-formed.
          return;
      }
    },
    [appendItem, cwd, chatId],
  );

  /** An event belongs to this pane only if its spawn is live and not retired. */
  const isCurrent = useCallback(
    (instance: number) =>
      instance === instanceRef.current && !retiredRef.current.has(instance),
    [],
  );

  const decide = useCallback(
    async (
      request: PermissionRequest,
      behavior: "allow" | "deny",
      always = false,
      updatedInput?: unknown,
    ) => {
      logDebug(chatId, "permission", `${behavior} · ${request.toolName}${always ? " (always)" : ""}`);
      // A refused question is not a refused command: say which it was, or the
      // model reads "denied" as "not allowed to ask" and asks again.
      const refusal =
        request.toolName === QUESTION_TOOL
          ? "The user dismissed the question without answering it."
          : "Denied by the user in mangouste";
      try {
        await permissionRespond(request.id, behavior, {
          message: behavior === "deny" ? refusal : undefined,
          updatedInput,
        });
      } catch (e) {
        const error = String(e);
        // The CLI already stopped waiting (timed out, typed over): there is
        // nothing left to answer, so the card resolves. Anything else means the
        // answer never reached the CLI, which is still blocked on it — marking
        // the card decided would leave the turn hung behind a card that can no
        // longer be clicked.
        if (!error.includes("no such pending permission request")) {
          logDebug(chatId, "permission", `answer not delivered: ${error}`);
          appendItem({
            kind: "notice",
            key: nextKey(),
            text: `Answer not delivered: ${error}. The prompt is still waiting.`,
            tone: "warn",
            action: null,
          });
          return;
        }
      }
      // Granted only once the answer has gone through. Granted before the
      // await, an ask for the same tool arriving meanwhile was waved through
      // on an answer that might never land, and undoing it on failure would
      // also undo a grant an earlier card had made.
      if (always) alwaysAllowRef.current.add(request.toolName);
      setPhase("receiving");
      setItems((current) =>
        current.map((item) =>
          item.kind === "permission" && item.request.id === request.id
            ? { ...item, decided: behavior }
            : item,
        ),
      );
    },
    [appendItem, chatId],
  );

  useEffect(() => {
    const subscriptions = [
      onClaudeMessage((event) => {
        if (event.chatId === chatId && isCurrent(event.instance)) {
          handleFrame(event.payload);
        }
      }),
      onClaudeStderr((event) => {
        if (event.chatId === chatId && isCurrent(event.instance)) {
          logDebug(chatId, "stderr", event.line);
          onSystemMessageRef.current(event.line);
        }
      }),
      onClaudeDebug((event) => {
        if (event.chatId !== chatId || !isCurrent(event.instance)) return;
        // The CLI stamps its own ISO time; the log has a time column already.
        const line = event.line.replace(/^\S+Z\s+/, "");
        logDebug(
          chatId,
          "cli",
          line.length > 160 ? `${line.slice(0, 160)}…` : line,
          event.line,
        );
      }),
      onPermissionRequest((request) => {
        // Each child names its own chat id on its prompt server's command line,
        // so an ask says who raised it. The old test was "am I the pane with a
        // turn in flight", which is only ever right when one chat is live.
        //
        // Unlike the instance-filtered listeners above, this one can land in a
        // cold pane — a detached daemon under this chat id raising an ask. On
        // purpose: a tab blocked on a human should say "awaiting" before it is
        // ever shown. The first spawn wipes the card with the rest of the
        // pre-spawn items and gets it back through status.pendingPermissions.
        if (request.chatId !== chatId) return;
        logDebug(chatId, "permission", `ask · ${request.toolName}`, request);
        if (alwaysAllowRef.current.has(request.toolName)) {
          void permissionRespond(request.id, "allow");
          return;
        }
        setSticky(true);
        setPhase(
          request.toolName === QUESTION_TOOL
            ? "awaiting your answer"
            : "awaiting your permission",
        );
        appendItem({ kind: "permission", key: nextKey(), request, decided: null });
      }),
      // The CLI gave up on the ask, so the card can no longer answer anything.
      // Ids are unique across chats, so no chat filter is needed.
      onPermissionWithdrawn((id) => {
        setItems((current) =>
          current.map((item) =>
            item.kind === "permission" && item.request.id === id && item.decided === null
              ? { ...item, decided: "withdrawn" }
              : item,
          ),
        );
      }),
      onClaudeToolActivity((event) => {
        if (event.chatId === chatId && isCurrent(event.instance)) {
          // Tail-only changes arrive every second; logging them would bury the
          // probe's real transitions.
          if (probeCommandRef.current !== event.command) {
            // Commands only: `full` is whole argv, which can carry a token.
            logDebug(chatId, "probe", event.command ?? "(tool finished)", {
              ...event,
              processes: event.processes?.map((p) => p.command),
            });
          }
          probeCommandRef.current = event.command;
          setToolActivity(event.command);
          setToolOutput(event.output);
          setToolProcesses(event.processes ?? []);
        }
      }),
      onClaudeExit((event) => {
        if (event.chatId !== chatId || !isCurrent(event.instance)) return;
        markAlive(false);
        setRunning(false);
        setPhase("exited");
        setPendingTool(null);
        setToolActivity(null);
        setToolOutput(null);
        setToolProcesses([]);
        setTurnStartedAt(null);
        // Nothing is going to answer the panels still waiting; a card saying so
        // beats one spinning until its timeout.
        abortControl(chatId, "claude exited");
        logDebug(chatId, "exit", `code ${event.code ?? "signal"}`);
        onSystemMessageRef.current(`claude exited (code ${event.code ?? "unknown"})`);
      }),
    ];
    return () => {
      for (const subscription of subscriptions) void subscription.then((fn) => fn());
    };
  }, [chatId, handleFrame, appendItem, isCurrent, setSticky, markAlive]);

  /* ---------- scrolling ---------- */

  /*
   * Only a scroll up lets go of the tail.
   *
   * The scroll event the pin itself raises is dispatched a frame later, and by
   * then the log may have grown again: a tool row pins, then the
   * `AskUserQuestion` card lands under it, and the event reads a card's height
   * of distance from the bottom. Judged on distance alone that looked like the
   * user scrolling away, so the log unpinned and the card was left below the
   * fold. A pinned log that has not moved up is still following.
   */
  const onScroll = useCallback(() => {
    const element = logRef.current;
    if (!element) return;
    const top = element.scrollTop;
    const movedUp = top < lastScrollTopRef.current - 1;
    lastScrollTopRef.current = top;
    const distanceFromBottom = element.scrollHeight - top - element.clientHeight;
    const sticky =
      distanceFromBottom < STICKY_THRESHOLD_PX || (stickyRef.current && !movedUp);
    if (sticky !== stickyRef.current) setSticky(sticky);
  }, [setSticky]);

  /*
   * Re-pin on measured height, not on state.
   *
   * Keying this off `items` missed everything that grows the log without adding
   * to it: a tool result landing in a card that `verbose` holds open, the dial
   * flipping to `verbose` and the reveal queue opening cards frame after frame
   * (each its own commit, long after any effect here has run), an attachment
   * thumbnail decoding, the composer growing into the log's space. The observer
   * sees all of them as the same thing, and fires before paint, so there is no
   * flash.
   *
   * A hidden pane measures zero; being shown again is a resize too, which is
   * what re-pins turns that streamed in while another tab was up.
   */
  useEffect(() => {
    const log = logRef.current;
    const body = bodyRef.current;
    if (!log || !body) return;
    const observer = new ResizeObserver(() => {
      if (stickyRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(body);
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  /*
   * Serve a request to open somewhere specific — a search hit, today.
   *
   * Once per token, and never while the pane is cold: a cold pane has rendered
   * nothing and its spawn reads `anchorRef` itself, so doing it here as well
   * would read the same window twice. Whichever of the two gets there first
   * marks the token, and the other skips.
   */
  useEffect(() => {
    if (!anchor || anchor.token === appliedAnchorRef.current || cold) return;
    appliedAnchorRef.current = anchor.token;
    if (anchor.offset === null) {
      // "Show me the session" only means something while a window is up: the
      // tail is what an unanchored log already shows, and re-reading it would
      // throw away whatever has streamed in since.
      if (!anchoredRef.current) return;
      void loadHistory(startGenerationRef.current, null, true);
      return;
    }
    void loadHistory(startGenerationRef.current, {
      offset: anchor.offset,
      before: WINDOW_RECORDS,
      after: WINDOW_RECORDS,
    });
  }, [anchor, cold, loadHistory]);

  /*
   * Put the anchored row on screen, once per window.
   *
   * In a frame rather than in the commit that created it: the row is in the DOM
   * by then, and `block: "center"` leaves room above for the reveal queue to go
   * on opening cards without pushing the row back off the top of the viewport.
   */
  useEffect(() => {
    if (!anchored?.key) return;
    const frame = window.requestAnimationFrame(() => {
      bodyRef.current?.querySelector('[data-anchor="true"]')?.scrollIntoView({
        block: "center",
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [anchored]);

  // Coming to the front means you want to type: a new session, or a tab switch
  // back to this one, should not need a click in the composer first.
  useEffect(() => {
    if (!visible) return;
    composerRef.current?.focus();
  }, [visible]);

  /* ---------- composer autocomplete ---------- */

  /** What the caret is sitting in: a `/command`, an `@mention`, or prose. */
  const trigger: ComposerTrigger = useMemo(() => detectTrigger(draft, caret), [draft, caret]);
  /** Native commands merged with the CLI's catalog; rebuilt only on reload. */
  const menuEntries = useMemo(() => buildMenu(catalog?.commands ?? []), [catalog]);
  const [menuDismissed, setMenuDismissed] = useState(false);

  // A fresh trigger is a fresh list, so the highlight goes back to the top and
  // an earlier Escape stops suppressing the menu.
  useEffect(() => {
    setMenuCursor(0);
    setMenuDismissed(false);
  }, [trigger?.kind, trigger?.query]);

  /*
   * `@` completion runs against mangouste's own file index rather than the
   * CLI's `file_suggestions` control request: the index is already here, it
   * answers locally, and it does not spend a round trip per keystroke.
   */
  useEffect(() => {
    if (trigger?.kind !== "file") {
      setFileMatches([]);
      return;
    }
    let cancelled = false;
    const query = trigger.query;
    const timer = setTimeout(() => {
      void searchFiles(cwd, query, 20)
        .then((entries) => {
          if (!cancelled) setFileMatches(entries.map((e) => e.path));
        })
        .catch(() => {
          if (!cancelled) setFileMatches([]);
        });
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trigger?.kind, trigger?.query, cwd]);

  const menuItems = useMemo<ComposerMenuItem[]>(() => {
    if (!trigger) return [];
    if (trigger.kind === "command") {
      return filterMenu(menuEntries, trigger.query).map((entry) => ({
        key: entry.name,
        insert: `/${entry.name} `,
        primary: `/${entry.name}`,
        hint: entry.argumentHint,
        secondary: entry.description,
        // Marks the ones that never reach the CLI, so it is clear which cost a
        // turn and which are answered in-app.
        badge: entry.native ? "app" : undefined,
      }));
    }
    return fileMatches.map((path) => {
      const relative = path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
      return { key: path, insert: `@${relative} `, primary: relative, secondary: path };
    });
  }, [trigger, menuEntries, fileMatches, cwd]);

  const menuOpen = trigger !== null && !menuDismissed && menuItems.length > 0;

  const pickMenu = useCallback(
    (index: number) => {
      if (!trigger) return;
      const item = menuItems[index];
      if (!item) return;
      const next = applyCompletion(draft, trigger, caret, item.insert);
      setDraft(next.draft);
      setCaret(next.caret);
      // React writes the value after this handler returns, so the caret has to
      // be placed on the next frame or it lands at the end of the old text.
      requestAnimationFrame(() => {
        const element = composerRef.current;
        if (!element) return;
        element.focus();
        element.setSelectionRange(next.caret, next.caret);
      });
    },
    [trigger, menuItems, draft, caret],
  );

  /* ---------- composing ---------- */

  /** Show a user turn and hand it to the CLI. The composer is the caller's. */
  const dispatchTurn = useCallback(
    async (text: string, images: PendingImage[]) => {
      setSticky(true);
      appendItem({
        kind: "user",
        key: nextKey(),
        text:
          images.length > 0
            ? `${text}${text ? "\n" : ""}[${images.length} image${images.length > 1 ? "s" : ""} attached]`
            : text,
      });
      // This turn was asked for, so the result before it closed exactly what it
      // said it closed. Sent into a running turn, it may only start after that
      // turn's own result, which must not be re-read as a pause either.
      if (runningRef.current) sentMidTurnRef.current = true;
      closedTurnKeyRef.current = null;
      setRunning(true);
      setCutOff(false);
      setPhase("sending");
      setTurnStartedAt(Date.now());
      logDebug(chatId, "send", text ? clipForSpinner(text) : "[images]");
      try {
        if (images.length === 0) {
          await claudeSend(chatId, text);
        } else {
          // Images must precede the text block, matching how the API reads them.
          const content = [
            ...images.map((image) => ({
              type: "image",
              source: { type: "base64", media_type: image.mediaType, data: image.data },
            })),
            ...(text ? [{ type: "text", text }] : []),
          ];
          await claudeSendRaw(chatId, {
            type: "user",
            message: { role: "user", content },
          });
        }
      } catch (e) {
        setRunning(false);
        setPhase("send failed");
        onSystemMessage(`send failed: ${e}`);
      }
    },
    [chatId, appendItem, setSticky],
  );

  /**
   * Respawn onto the account in effect when the live process is on another.
   *
   * Asks the backend rather than trusting a cached event: a switch made a
   * moment ago in the Usage header must already count for this message. The
   * restart resumes the same session id, and the backend copies the transcript
   * across first when the two accounts do not share `projects`.
   */
  const followAccount = useCallback(async () => {
    const spawned = spawnedAccountRef.current;
    if (!spawned) return;
    let listed: Awaited<ReturnType<typeof accountList>>;
    try {
      listed = await accountList();
    } catch {
      return;
    }
    const current = listed.current;
    if (current === spawned) return;
    // The tab can close during that round trip, and a pane that is gone must
    // not start a process nobody will see.
    if (!aliveRef.current) return;
    await spawn("restart");
    // A spawn that failed has already said so; "moved" would be untrue.
    if (!aliveRef.current) return;
    appendItem({
      kind: "notice",
      key: nextKey(),
      // By what the switcher calls them, not by their directories.
      text: `moved to account ${titleOf(listed.accounts, current)}: this session was running on ${titleOf(listed.accounts, spawned)}.`,
      tone: "info",
    });
  }, [spawn, appendItem]);
  /** The one move a typed message and a scheduled one share when they overlap. */
  const moveAccount = useMemo(() => shareInFlight(followAccount), [followAccount]);

  /**
   * A send asked for before it could go: the effect further down makes it once
   * the process is up and every image is read.
   */
  const sendWhenReadyRef = useRef(false);
  const sendState = composerSend({
    alive,
    text: draft,
    attachments: attachments.length,
    reading: imageReads,
  });

  const send = useCallback(async () => {
    const text = draft.trim();
    if (sendState === "nothing") return;
    // Sent now it would go without the images still being read, and those would
    // turn up in the composer afterwards, on the next message.
    if (sendState === "wait") {
      sendWhenReadyRef.current = true;
      return;
    }

    /*
     * A command mangouste answers itself never reaches the CLI.
     *
     * These are the interactive panels a `--print` session refuses outright,
     * plus the few it answers with one line of prose where the control protocol
     * hands back the data the TUI panel is drawn from. Either way there is no
     * turn and no tokens, so none of the running/elapsed bookkeeping applies.
     */
    const parsed = attachments.length === 0 ? parseSlash(text) : null;
    const native = parsed ? toNative(parsed.name) : null;
    if (parsed && native) {
      setDraft("");
      setCaret(0);
      setSticky(true);
      appendItem({ kind: "user", key: nextKey(), text });
      appendItem({ kind: "panel", key: nextKey(), command: native, args: parsed.args });
      logDebug(chatId, "send", `/${native} · answered in-app`);
      return;
    }

    // Idle only: a turn in flight is still the old account's, and a message
    // sent now queues behind it in that same process.
    if (!runningRef.current) {
      if (followingAccountRef.current) return;
      followingAccountRef.current = true;
      try {
        await moveAccount();
      } finally {
        followingAccountRef.current = false;
      }
      // Nothing to send to: the move failed, or the pane closed meanwhile. The
      // draft stays where it is.
      if (!aliveRef.current) return;
    }

    // Only what was sent is cleared. A move to another account can take a
    // while, and whatever was typed during it is still the person's.
    setDraft((current) => (current === draft ? "" : current));
    setCaret(0);
    setAttachments((current) => removeSent(current, attachments));
    await dispatchTurn(text, attachments);
  }, [draft, attachments, sendState, chatId, appendItem, setSticky, dispatchTurn, moveAccount]);

  /*
   * A turn sent from outside the composer: a session's scheduled follow-up
   * landing here. It goes straight to the CLI and leaves the draft alone, since
   * whatever is half-typed belongs to the person, not to the schedule. Queued
   * until the process is up, like a pasted prompt's send.
   *
   * What has been served is remembered by chat id, outside the pane: the list
   * outlives this mount, and a session reopened under the same id must not send
   * the turns its previous pane already sent. See `servedRequests.ts`. Each is
   * marked only as it goes: App drops a one-off schedule once it is served, so
   * a turn marked early and then not sent would be lost.
   */
  const directTurnsRef = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!alive || unserved(chatId, "direct", directRequests).length === 0) return;
    // In order, one frame each, each written before the next is sent; the CLI
    // queues a turn that arrives while one runs.
    const pass = () =>
      sendDirectTurns({
        pending: () => unserved(chatId, "direct", directRequestsRef.current),
        running: () => runningRef.current,
        alive: () => aliveRef.current,
        move: moveAccount,
        serve: (request) => markServed(chatId, "direct", request.token),
        send: (request) => dispatchTurn(request.text, []),
      });
    // One pass at a time. This effect runs again while a pass is waiting on an
    // account move (the restart, or another request), and what that pass has
    // not marked yet must not go twice. A pass that finds nothing left is a no-op.
    directTurnsRef.current = directTurnsRef.current.then(pass, pass);
  }, [alive, chatId, directRequests, dispatchTurn, moveAccount]);

  /*
   * A prompt from the rail. It lands after whatever is already typed rather
   * than over it, and "send" is deferred to the render that has it in `draft`,
   * since `send` reads the draft it closed over. The send effect is declared
   * first on purpose: in the commit that pastes, it runs before the flag is
   * raised, so it is the next commit's `send`, with the new draft, that fires.
   *
   * An Enter pressed while images are being read comes through here too: `send`
   * raises the flag again until the last one is in.
   */
  useEffect(() => {
    // Held until the process is up, which for a session opened by the prompt
    // itself is a spawn away. Typing in the meantime cancels it (see onChange):
    // the send was for the prompt, not for whatever it has turned into.
    if (!sendWhenReadyRef.current || !alive) return;
    sendWhenReadyRef.current = false;
    void send();
  }, [send, alive]);
  useEffect(() => {
    // By chat id, not per mount, for the same reason as the turns above: the
    // request is still in App state when this session's tab is opened again.
    if (!pasteRequest || pasteRequest.token <= servedUpTo(chatId, "paste")) return;
    markServed(chatId, "paste", pasteRequest.token);
    setDraft((current) => {
      const next = appendToDraft(current, pasteRequest.text);
      setCaret(next.length);
      return next;
    });
    sendWhenReadyRef.current = pasteRequest.submit;
    composerRef.current?.focus();
  }, [chatId, pasteRequest]);

  /** Shift+Tab, as in the CLI. A ref: the picker it calls is made further down. */
  const cycleModeRef = useRef<() => void>(() => {});

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // The popup owns these keys while it is up, so they are intercepted
      // before Enter can send a half-typed command name.
      if (menuOpen) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setMenuCursor((cursor) => Math.min(cursor + 1, menuItems.length - 1));
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setMenuCursor((cursor) => Math.max(cursor - 1, 0));
          return;
        }
        if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.ctrlKey)) {
          event.preventDefault();
          pickMenu(menuCursor);
          return;
        }
        if (event.key === "Escape") {
          // preventDefault matters: the window-level handler reads it to decide
          // whether Escape was already spoken for, and this one must not
          // interrupt the turn as well.
          event.preventDefault();
          setMenuDismissed(true);
          return;
        }
      }
      // VSCode chat semantics: Enter sends, Shift+Enter inserts a newline.
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey) {
        event.preventDefault();
        void send();
        return;
      }
      // With another modifier held it is some other chord, the window manager's
      // or the app's, and not a request to change what claude may do.
      if (event.key === "Tab" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        cycleModeRef.current();
      }
    },
    [menuOpen, menuItems.length, menuCursor, pickMenu, send],
  );

  /**
   * Files dropped on this pane, from the desktop or the Explorer.
   *
   * Images attach the way a pasted screenshot does. Anything else goes in as an
   * `@` mention at the caret, which the CLI resolves and reads itself, so a
   * dropped log is a path in the draft and not its contents. A web link goes in
   * beside them as its own text.
   */
  const takeDrop = useCallback(
    async (files: string[], links: string[]) => {
      let kinds: ("file" | "dir" | null)[];
      try {
        kinds = files.length > 0 ? await statPaths(files) : [];
      } catch (error) {
        onSystemMessageRef.current(`drop failed: ${error}`);
        return;
      }
      const kindOf = new Map(files.map((path, index) => [path, kinds[index] ?? null]));
      const plan = partitionDrop(files, (path) => kindOf.get(path) ?? null);
      if (files.length > 0 && plan.images.length === 0 && plan.mentions.length === 0) {
        const others = files.length > 1 ? ` and ${files.length - 1} more` : "";
        onSystemMessageRef.current(`nothing to attach: ${baseName(files[0])}${others} not found`);
      }
      const inserts = [...plan.mentions.map(({ path, dir }) => mentionFor(path, cwd, dir)), ...links];
      if (inserts.length > 0) {
        const next = insertMentions(draftRef.current, caretRef.current, inserts);
        // Ahead of the render, so a second drop before it lands builds on this one.
        draftRef.current = next.draft;
        caretRef.current = next.caret;
        setDraft(next.draft);
        setCaret(next.caret);
        requestAnimationFrame(() => {
          const element = composerRef.current;
          if (!element) return;
          element.focus();
          element.setSelectionRange(next.caret, next.caret);
        });
      }
      // One at a time: each decode holds a full-size bitmap, and fifty photos
      // dropped at once must not hold fifty.
      let attached = 0;
      for (const path of plan.images) {
        try {
          const image = await imageFile(path);
          setAttachments((current) => [...current, { id: `img-${sequenceRef.current++}`, ...image }]);
          attached += 1;
        } catch (error) {
          onSystemMessageRef.current(`could not attach ${baseName(path)}: ${error}`);
          // An Enter waiting on this image was for a message that had it.
          sendWhenReadyRef.current = false;
        }
      }
      if (inserts.length === 0 && attached > 0) composerRef.current?.focus();
    },
    [cwd],
  );
  const acceptDrop = useCallback(
    (paths: string[]) => {
      const { files, links } = splitDrop(paths);
      const take = () => takeDrop(files, links);
      // Counted from here and not from the first decode: Enter can land while
      // the paths are still being looked up.
      return files.some(isImagePath) ? holding(countReads, take) : take();
    },
    [takeDrop, countReads],
  );
  /** A drag carrying files is over this pane: draw the outline. */
  const [dropHover, setDropHover] = useState(false);
  useEffect(
    () =>
      dropRegistry.register(chatId, {
        drop: (paths) => void acceptDrop(paths),
        hover: setDropHover,
      }),
    [chatId, acceptDrop],
  );
  /**
   * Explorer rows dragged in, which arrive as DOM drags rather than OS drops.
   * Counted rather than flagged: every child the pointer crosses fires its own
   * enter and leave, and WebKit gives the leave no related target to test.
   */
  const dragDepth = useRef(0);
  // The enter/leave count only balances while the elements stay put. A row
  // streamed away under the pointer takes its leave with it, so any drag
  // ending anywhere in the window takes the outline down too.
  useEffect(() => {
    if (!dropHover) return;
    const reset = () => {
      dragDepth.current = 0;
      setDropHover(false);
    };
    window.addEventListener("dragend", reset, true);
    window.addEventListener("drop", reset, true);
    return () => {
      window.removeEventListener("dragend", reset, true);
      window.removeEventListener("drop", reset, true);
    };
  }, [dropHover]);
  const carriesPath = (event: React.DragEvent) => event.dataTransfer.types.includes(PATH_MIME);
  const onDragEnter = useCallback((event: React.DragEvent) => {
    if (!carriesPath(event)) return;
    dragDepth.current += 1;
    setDropHover(true);
  }, []);
  const onDragOver = useCallback((event: React.DragEvent) => {
    if (!carriesPath(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);
  const onDragLeave = useCallback((event: React.DragEvent) => {
    if (!carriesPath(event)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDropHover(false);
  }, []);
  const onDrop = useCallback(
    (event: React.DragEvent) => {
      if (!carriesPath(event)) return;
      // Also keeps the composer from pasting the row's text/plain path itself.
      event.preventDefault();
      dragDepth.current = 0;
      setDropHover(false);
      const path = event.dataTransfer.getData(PATH_MIME);
      if (path) void acceptDrop([path]);
    },
    [acceptDrop],
  );

  const onPaste = useCallback(async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // Trust the webview when it does surface an image; fall back to the system
    // clipboard, which is the path that actually fires under WebKitGTK.
    const hasImageItem = Array.from(event.clipboardData?.items ?? []).some((item) =>
      item.type.startsWith("image/"),
    );
    const hasText = (event.clipboardData?.getData("text/plain") ?? "").length > 0;
    if (hasText && !hasImageItem) return;

    // Decided synchronously: after the first await the event has already been
    // dispatched, so a late preventDefault is a no-op — which is what pasted
    // the text of a text+image clipboard alongside the attached image.
    event.preventDefault();
    try {
      // Attached inside the hold: let go first, an Enter waiting on this image
      // could go in the gap without it.
      await holding(countReads, async () => {
        const image = await clipboardImage();
        if (!image) return;
        setAttachments((current) => [
          ...current,
          { id: `img-${sequenceRef.current++}`, ...image },
        ]);
      });
    } catch (error) {
      // An Enter waiting on this image was for a message that had it.
      sendWhenReadyRef.current = false;
      onSystemMessageRef.current(`could not attach the pasted image: ${error}`);
    }
  }, [countReads]);

  const interrupt = useCallback(async () => {
    try {
      await claudeInterrupt(chatId, `interrupt-${Date.now()}`);
    } catch {
      // The interrupt frame could not be written, so the process is the problem.
      // A refusal here is swallowed: the kill is ownership-checked in Rust, and
      // a pane that cannot end its own chat has nothing further to try.
      await claudeKill(chatId).catch(() => {});
    }
    setRunning(false);
  }, [chatId]);

  // The activity line advertises "esc to interrupt"; make that true.
  useEffect(() => {
    // Beside another session, only the side holding focus may be cut off.
    if (!running || !front) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Where the key was typed, and not `document.activeElement`: React may
      // have taken a rename box down before the event gets this far.
      const target = event.target instanceof Element ? event.target : null;
      const press = {
        defaultPrevented: event.defaultPrevented,
        editable: target !== null && target.closest(EDITABLE) !== null,
        insidePane: target !== null && paneRef.current?.contains(target) === true,
      };
      if (!escapeInterrupts(press)) return;
      // Panes for background tabs stay mounted (hidden); only the visible one
      // may catch Escape, or a background turn gets cut off too.
      if (!logRef.current || logRef.current.offsetParent === null) return;
      event.preventDefault();
      void interrupt();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [running, front, interrupt]);

  // Push stats up whenever any of them move.
  useEffect(() => {
    onStats({ sessionId, model, contextTokens, costUsd });
  }, [onStats, sessionId, model, contextTokens, costUsd]);

  /**
   * Say what just happened to the session, in the transcript.
   *
   * The strip's highlight is where a pick lands, but a highlight cannot tell
   * "the live process took this" from "the CLI refused and it is armed for the
   * next spawn" — and those read identically to anyone who just clicked.
   */
  const emitNotice = useCallback(
    (text: string, tone: NoticeTone = "info", action: NoticeAction | null = null) => {
      appendItem({ kind: "notice", key: nextKey(), text, tone, action });
    },
    [appendItem],
  );

  const runNoticeAction = useCallback(
    (action: NoticeAction) => {
      if (action.kind === "restart") void restart();
    },
    [restart],
  );

  /**
   * Respawn so a change the live process cannot take lands now.
   *
   * The choice is already armed in its ref, so the respawn picks it up and
   * resumes the same session id. A turn in flight is interrupted first rather
   * than killed mid-write, and asked to carry on once the new process is up —
   * the pick is what the person wanted, the turn is what they were waiting on.
   *
   * Liveness is read now, not from the render the pick was made in: this runs
   * after an await, and a process that exited meanwhile is not one to bring
   * back. The pick stays armed for whoever starts the session next.
   */
  const restartToApply = useCallback(
    async (what: string) => {
      if (!aliveRef.current) return;
      const wasRunning = runningRef.current;
      if (wasRunning) await interrupt();
      await spawn("restart");
      // A spawn that failed has already said so; "restarted" would be untrue,
      // and there is nothing up to send the resume to.
      if (!aliveRef.current) return;
      emitNotice(
        wasRunning
          ? `restarted to apply ${what}, picking the interrupted turn back up.`
          : `restarted to apply ${what}.`,
      );
      if (wasRunning) await dispatchTurn(RESUME_AFTER_RESTART, []);
    },
    [interrupt, spawn, emitNotice, dispatchTurn],
  );

  /*
   * A control request moved the live process, so the composer switch that arms
   * the next spawn has to move with it — otherwise the two disagree and the
   * strip claims a pending change that already happened.
   */
  const applyModel = useCallback(
    (value: string) => {
      modelAliasRef.current = value;
      setModelAlias(value);
      setSpawnedModelAlias(value);
      onModel(value);
    },
    [onModel],
  );

  const applyPermissionMode = useCallback((mode: string) => {
    permissionModeRef.current = mode;
    setPermissionMode(mode);
    setSpawnedPermissionMode(mode);
  }, []);

  /*
   * Composer picks go to the live process over the control channel, the same
   * one /model and /permissions use, so a switch lands on the session already
   * running instead of waiting for the next spawn. The choice is armed locally
   * either way: with no process to talk to — or with a CLI too old to answer —
   * it falls back to the pending-until-restart behaviour the strip advertises.
   */
  const pickModel = useCallback(
    (alias: string) => {
      modelAliasRef.current = alias;
      setModelAlias(alias);
      onModel(alias);
      if (!aliveRef.current) {
        emitNotice(`model armed: ${alias}, applies when this session starts.`);
        return;
      }
      // A respawn aborts whatever was asked of the outgoing process, and it
      // launches with this pick already armed. Answering that abort with the
      // fallback below respawned a second time.
      const generation = startGenerationRef.current;
      void controlSetModel(chatId, modelArg(alias))
        .then((result) => {
          const applied = result.model ?? alias;
          logDebug(chatId, "control", `set_model · ${applied}`);
          setSpawnedModelAlias(alias);
          emitNotice(`model: ${applied}, applied to the running session.`);
        })
        .catch((e) => {
          logDebug(chatId, "control", `set_model failed: ${String(e)}`);
          if (generation !== startGenerationRef.current) return;
          void restartToApply(`model ${alias}`);
        });
    },
    [chatId, emitNotice, onModel, restartToApply],
  );

  /**
   * Pick a feedback level. Live at once: the process already forwards subagent
   * text, so the level only changes what this pane renders.
   */
  const pickFeedback = useCallback(
    (next: FeedbackLevel) => {
      setLevel(next);
      onFeedback(next);
      emitNotice(`verbosity: ${next}.`);
    },
    [emitNotice, onFeedback],
  );

  /**
   * Set the thinking effort on the live process, over `apply_flag_settings`.
   *
   * Every level goes that way, `max` and `default` included, so a switch never
   * costs the turn in flight. That turn keeps the effort it started with and
   * the pick takes over from the next one, which the notice says rather than
   * leaving "applied" to mean two things. What the session is set to is read
   * back rather than assumed, and the strip follows the answer. Only a patch
   * the CLI refuses or never answers falls back to a respawn, which applies the
   * pick at launch.
   */
  const pickEffort = useCallback(
    async (next: EffortLevel) => {
      effortRef.current = next;
      setEffort(next);
      onEffort(next);
      if (!aliveRef.current) {
        emitNotice(`effort armed: ${next}, applies when this session starts.`);
        return;
      }
      // Read before anything is awaited: it is the turn running when the patch
      // lands that keeps its level, not whichever is running when it is answered.
      const midTurn = runningRef.current;
      const pick = (effortPickRef.current += 1);
      const generation = startGenerationRef.current;
      // A newer pick owns the strip, a process spawned since took the armed
      // level at launch, and one that exited takes it at the next start. In
      // each case this pick's answer describes nothing live.
      const superseded = () =>
        pick !== effortPickRef.current ||
        generation !== startGenerationRef.current ||
        !aliveRef.current;
      try {
        await controlApplyFlagSettings(chatId, { effortLevel: liveEffortSetting(next) });
      } catch (e) {
        logDebug(chatId, "control", `apply_flag_settings failed: ${String(e)}`);
        if (!superseded()) void restartToApply(`effort ${next}`);
        return;
      }
      logDebug(chatId, "control", `apply_flag_settings · effortLevel ${next}`);
      // A read that fails is not a switch that failed: the patch was taken.
      const reported = await controlSettings(chatId)
        .then((settings) => settings.applied?.effort)
        .catch(() => undefined);
      if (superseded()) return;
      const outcome = effortOutcome(next, reported);
      if (outcome.kind === "held") {
        setSpawnedEffort(outcome.running);
        emitNotice(
          `effort: ${next} was not taken, the session runs at ${outcome.running}. A maxEffortLevel setting, CLAUDE_CODE_EFFORT_LEVEL or a model without that level can hold it there.`,
          "warn",
        );
        return;
      }
      setSpawnedEffort(next);
      // "default" names no level, so say which one it came to.
      const resolved = next === "default" && outcome.running ? ` (${outcome.running})` : "";
      emitNotice(
        midTurn
          ? `effort: ${next}${resolved}, applies from the next turn. The one in flight keeps its level.`
          : `effort: ${next}${resolved}, applied to the running session.`,
      );
    },
    [chatId, emitNotice, onEffort, restartToApply],
  );

  const pickPermissionMode = useCallback(
    (mode: string) => {
      permissionModeRef.current = mode;
      setPermissionMode(mode);
      // Claimed before the request goes out, not after it answers: the CLI's
      // own `status` frame for this change can land first, and it would
      // otherwise be reported as a move the session made on its own.
      noticedModeRef.current = mode;
      if (!aliveRef.current) {
        emitNotice(`permission mode armed: ${modeLabel(mode)}, applies when this session starts.`);
        return;
      }
      // As in `pickModel`: a process spawned since took this pick at launch.
      const generation = startGenerationRef.current;
      void controlSetPermissionMode(chatId, mode)
        .then((result) => {
          const applied = result.mode ?? mode;
          logDebug(chatId, "control", `set_permission_mode · ${applied}`);
          permissionModeRef.current = applied;
          setPermissionMode(applied);
          setSpawnedPermissionMode(applied);
          noticedModeRef.current = applied;
          emitNotice(`permission mode: ${modeLabel(applied)}, applied to the running session.`);
        })
        .catch((e) => {
          logDebug(chatId, "control", `set_permission_mode failed: ${String(e)}`);
          // The pick is armed for the next spawn, so respawning applies it
          // instead of leaving the switch looking like it did nothing. The
          // refusal people hit is
          // `bypassPermissions`, which the CLI will not raise a process into
          // unless it was launched there; a restart resumes the same session id,
          // so applying it that way costs the transcript nothing.
          if (generation !== startGenerationRef.current) return;
          void restartToApply(`permission mode ${modeLabel(mode)}`);
        });
    },
    [chatId, emitNotice, restartToApply],
  );
  useEffect(() => {
    cycleModeRef.current = () => pickPermissionMode(nextMode(permissionModeRef.current));
  }, [pickPermissionMode]);

  const panelContext = useMemo<PanelContext>(
    () => ({
      chatId,
      cwd,
      sessionId,
      catalog,
      permissionMode: spawnedPermissionMode,
      onModelApplied: applyModel,
      onPermissionModeApplied: applyPermissionMode,
    }),
    [chatId, cwd, sessionId, catalog, spawnedPermissionMode, applyModel, applyPermissionMode],
  );

  /**
   * The items this level shows.
   *
   * Forwarding is a spawn flag, so frames keep arriving after a drop back to
   * `normal`. Dropping them here rather than at ingest means raising the level
   * again shows the ones that arrived in between, instead of a gap. A hidden
   * frame gives back the same list, so a fan-out nobody is watching does not
   * re-render the whole log once per frame.
   */
  const shownItemsRef = useRef<ChatItem[]>(items);
  const shownItems = useMemo(() => {
    const shown = showsSubagents(level) ? items : items.filter((item) => item.kind !== "subagent");
    shownItemsRef.current = keepIfSame(shownItemsRef.current, shown);
    return shownItemsRef.current;
  }, [items, level]);
  const shownResults = useMemo(
    () => (showsSubagents(level) ? { ...subagentResults, ...toolResults } : toolResults),
    [toolResults, subagentResults, level],
  );
  const timeline = useMemo(() => toTimeline(shownItems, shownResults), [shownItems, shownResults]);

  /**
   * The card the probe's output file belongs to: the newest top-level Bash
   * call still without a result. The probe names one process, the newest, so
   * parallel calls show live output on the latest only.
   */
  const liveTool = useMemo(() => {
    // At `verbose` the tail rides under the spinner instead; one copy is enough.
    if (toolOutput === null || tailsActivity(level)) return null;
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      const entry = timeline[index];
      if (entry.kind === "tool" && entry.block.name === "Bash" && !toolResults[entry.block.id]) {
        return { toolId: entry.block.id, path: toolOutput };
      }
    }
    return null;
  }, [timeline, toolResults, toolOutput, level]);

  const statusLabel = useMemo(() => {
    // "stopped" claims an exit; a cold pane simply has not started yet.
    if (!alive) return warmed ? "stopped" : "not started";
    return running ? "working…" : "ready";
  }, [alive, running, warmed]);

  /**
   * The whole transcript as text, for "Copy Conversation".
   *
   * Rendered from the timeline rather than from the raw frames, so what lands on
   * the clipboard is what is on screen — tool payloads included, permission
   * cards not.
   */
  const transcriptText = useCallback(
    () =>
      timeline
        .map((entry) => {
          const text = entryText(entry);
          return text === null ? null : `[${entry.kind}] ${text}`;
        })
        .filter((line): line is string => line !== null)
        .join("\n\n"),
    [timeline],
  );

  /** Chat-wide entries, shared by the log's rows and its background. */
  const logMenu = useCallback(
    (): MenuEntry[] => [
      {
        label: "Show Times",
        checked: timesOn,
        run: () => setChatTimesShown(!timesOn),
      },
      "separator",
      {
        label: "Copy Conversation",
        disabled: timeline.length === 0,
        run: () => void copyText(transcriptText()),
      },
      {
        label: "Scroll to Latest",
        run: () => {
          const log = logRef.current;
          if (log) log.scrollTop = log.scrollHeight;
        },
      },
      "separator",
      running
        ? { label: "Interrupt Turn", accelerator: CHORD.dismiss, danger: true, run: () => void interrupt() }
        : { label: "Restart Session", run: () => void restart() },
    ],
    [timeline.length, transcriptText, running, interrupt, restart, timesOn],
  );

  /** Right-click in the composer: what to do with the draft, then the field. */
  const composerMenu = useCallback(
    (): MenuEntry[] => [
      {
        label: "Send",
        accelerator: CHORD.send,
        disabled: sendState === "nothing",
        run: () => void send(),
      },
      running && {
        label: "Interrupt Turn",
        accelerator: CHORD.dismiss,
        danger: true,
        run: () => void interrupt(),
      },
      draft !== "" && { label: "Clear Draft", run: () => setDraft("") },
      attachments.length > 0 && {
        label: `Remove ${attachments.length} Attachment${attachments.length === 1 ? "" : "s"}`,
        run: () => setAttachments([]),
      },
      "separator",
      "editing",
      "separator",
      inputHeight !== COMPOSER_DEFAULT && {
        label: "Reset Composer Height",
        run: resetComposerHeight,
      },
      { label: "Restart Session", run: () => void restart() },
    ],
    [sendState, draft, attachments.length, running, send, interrupt, restart, inputHeight],
  );

  return (
    <div
      className="chat"
      ref={paneRef}
      {...{ [DROP_ATTR]: chatId }}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dropHover && (
        <div className="chat-drop-overlay" aria-hidden="true">
          <span>Drop to attach images, mention files or add links</span>
        </div>
      )}
      {/* Outside the scroller on purpose: it is the only thing saying that the
          rows below are not the newest ones, so it has to stay put while you
          read them. */}
      {anchored && (
        <div className="anchor-banner">
          <span className="anchor-note">
            {anchored.atStart ? "from the start of the session" : "part-way in"}
            {anchored.atEnd ? " · up to the live end" : ""}
          </span>
          <button
            className="toggle-button"
            disabled={anchored.atStart || running}
            title={
              running
                ? "A turn is streaming into this pane; wait for it to finish."
                : "Read further back from here"
            }
            onClick={() =>
              void loadHistory(startGenerationRef.current, {
                offset: anchored.offset,
                before: anchored.before + WINDOW_RECORDS,
                after: anchored.after,
              })
            }
          >
            ↑ earlier
          </button>
          <button
            className="toggle-button"
            disabled={anchored.atEnd || running}
            title={
              running
                ? "A turn is streaming into this pane; wait for it to finish."
                : "Read further forward from here"
            }
            onClick={() =>
              void loadHistory(startGenerationRef.current, {
                offset: anchored.offset,
                before: anchored.before,
                after: anchored.after + WINDOW_RECORDS,
              })
            }
          >
            later ↓
          </button>
          <button
            className="toggle-button"
            disabled={running}
            title={
              running
                ? "A turn is streaming into this pane; wait for it to finish."
                : "Back to the end of the conversation"
            }
            onClick={() => void loadHistory(startGenerationRef.current, null, true)}
          >
            latest
          </button>
        </div>
      )}
      <div
        className="chat-log selectable"
        ref={logRef}
        onScroll={onScroll}
        onContextMenu={(event) =>
          menu.openContextMenu(event, ["editing", "separator", ...logMenu()])
        }
      >
        <div className="chat-log-body" ref={bodyRef}>
          <LinkContext.Provider value={linkActions}>
            <Timeline
              entries={timeline}
              toolResults={shownResults}
              anchorKey={anchored?.key ?? null}
              onOpenFile={onOpenFile}
              onDecide={decide}
              onNoticeAction={runNoticeAction}
              noticeActionsReady={!running}
              panelContext={panelContext}
              logMenu={logMenu}
              level={level}
              times={timesOn}
              live={liveTool}
            />
          </LinkContext.Provider>

          {running && !awaitingPermission && (
            <Activity
              detail={
                pendingTool
                  ? [pendingTool.name, pendingTool.detail].filter(Boolean).join(" · ")
                  : null
              }
              startedAt={pendingTool?.startedAt ?? turnStartedAt}
              sub={toolActivity}
              processes={tailsActivity(level) ? toolProcesses : null}
              output={tailsActivity(level) ? toolOutput : null}
            />
          )}
        </div>
      </div>

      <Resizer orientation="horizontal" onDelta={onComposerDrag} />
      <div
        className="chat-composer"
        onContextMenu={(event) => menu.openContextMenu(event, composerMenu())}
      >
        {(attachments.length > 0 || imageReads > 0) && (
          <div className="attachment-strip">
            {attachments.map((image) => (
              <span className="attachment-chip" key={image.id}>
                <img
                  alt=""
                  src={`data:${image.mediaType};base64,${image.data}`}
                  className="attachment-thumb"
                />
                <span>
                  {image.width}×{image.height}
                </span>
                <button
                  onClick={() =>
                    setAttachments((current) => current.filter((a) => a.id !== image.id))
                  }
                  title="Remove"
                >
                  ×
                </button>
              </span>
            ))}
            {imageReads > 0 && <span className="attachment-chip">reading image…</span>}
          </div>
        )}
        <div className="composer-box">
          <div className="composer-input">
            <textarea
              ref={composerRef}
              value={draft}
              style={{ height: inputHeight }}
              onPaste={(event) => void onPaste(event)}
              placeholder={
                alive
                  ? "Message Claude…  (/ for commands, @ for files)"
                  : warmed
                    ? "Not running"
                    : "Not started"
              }
              onChange={(event) => {
                sendWhenReadyRef.current = false;
                setDraft(event.target.value);
                setCaret(event.target.selectionStart ?? event.target.value.length);
              }}
              // Fires on every caret move, arrow keys included, which is what
              // decides whether an `@` mention is under the cursor.
              onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
              onFocus={() => setMenuDismissed(false)}
              onBlur={() => setMenuDismissed(true)}
              onKeyDown={onKeyDown}
              spellCheck={false}
            />
            {menuOpen && (
              <ComposerMenu
                items={menuItems}
                cursor={menuCursor}
                onPick={pickMenu}
                onHover={setMenuCursor}
              />
            )}
          </div>
          <ComposerBar
            running={running}
            alive={alive}
            statusLabel={statusLabel}
            costUsd={costUsd}
            models={MODELS.map((alias) => ({
              alias,
              detail: modelDetail(
                alias,
                catalog?.models ?? [],
                alive && alias === spawnedModelAlias ? model : null,
              ),
            }))}
            model={{ value: modelAlias, running: spawnedModelAlias, onPick: pickModel }}
            effort={{ value: effort, running: spawnedEffort, onPick: (next) => void pickEffort(next) }}
            permission={{ value: permissionMode, running: spawnedPermissionMode, onPick: pickPermissionMode }}
            level={level}
            onLevel={pickFeedback}
            sessionId={sessionId}
            onCopySessionId={() => sessionId && void copyText(sessionId)}
            canSend={sendState !== "nothing"}
            onSend={() => void send()}
            onStop={() => void interrupt()}
            onRestart={() => void restart()}
          />
        </div>
      </div>
    </div>
  );
});
