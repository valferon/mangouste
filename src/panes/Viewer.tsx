import {
  memo,
  useCallback,
  useEffect,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  blameAge,
  blameAuthor,
  blameRows,
  blameShown,
  blameTitle,
  blameVersion,
  isUncommitted,
  setBlameShown,
  subscribeBlame,
} from "../lib/blame";
import { HEX_ROW, decodeBase64, formatBytes, hexRows, previewFor } from "../lib/binary";
import { copyText } from "../lib/editing";
import { highlightCode, highlightDiff, languageForPath } from "../lib/highlight";
import { diffFileHeaderPath, diffHeaderPath, diffLineClass } from "../lib/diff";
import { clearEditorFacts, factsFor, publishEditorFacts } from "../lib/editorFacts";
import {
  asFieldText,
  findAll,
  linePitch,
  linePosition,
  locateMatch,
  nearestFrom,
  revealOffset,
  type FindResult,
  type MatchTarget,
  type Span,
} from "../lib/findInFile";
import {
  formatText,
  gitBlame,
  gitShow,
  openInDefaultApp,
  readFileBytes,
  readTextFileMeta,
  revealPath,
  writeTextFile,
} from "../lib/ipc";
import { matchChord } from "../lib/commands";
import { CHORD } from "../lib/keybindings";
import { useMenu, type MenuEntry } from "../lib/menu";
import { baseName, parentDir } from "../lib/paths";
import { KEYS, readBoolean, writeBoolean } from "../lib/persist";
import { Markdown } from "./Markdown";
import type { Blame, BlameCommit, FileBytes } from "../lib/types";

/**
 * Ceiling on rendered diff lines. One DOM node per line with no virtualisation,
 * so an unbounded patch — a commit touching a generated file — otherwise locks
 * the renderer up for seconds.
 */
const MAX_DIFF_LINES = 5000;

/**
 * Start of the marker `git.rs` appends when a patch hit its byte budget. No git
 * output line can begin with it, so a prefix test is unambiguous. Keep in sync
 * with `patch_cut_marker()` there.
 */
const PATCH_CUT_MARKER = "… patch cut off at";

/** One file's worth of a multi-file patch, as its own collapsible block. */
interface PatchFile {
  /** `diff --git` line index, which is unique within a patch. */
  key: number;
  label: string;
  /** Post-image path (pre-image for a delete), which names the grammar. */
  path: string | null;
  lines: string[];
  added: number;
  removed: number;
}

/**
 * Number of files a patch can hold before sections open collapsed.
 *
 * A commit touching thirty files is a list to scan, not a wall to scroll; one
 * touching three is something you came to read.
 */
const AUTO_EXPAND_FILES = 6;

/**
 * Size past which the editor stops colouring and shows plain text.
 *
 * Higher than the chat's ceiling: a file this pane opens is being read, and
 * every keystroke re-tokenises the whole buffer, so the number is set by what
 * stays responsive to type in rather than by what is worth reading.
 */
const EDITOR_HIGHLIGHT_MAX = 200_000;

/** Path a `diff --git a/x b/y` header is about, preferring the post-image. */
function fileLabelOf(header: string): string {
  const match = header.match(/^diff --git a\/(.+?) b\/(.+)$/);
  if (!match) return header.replace(/^diff --git /, "");
  const [, before, after] = match;
  if (after === "dev/null") return `${before} (deleted)`;
  if (before === "dev/null") return `${after} (new)`;
  return before === after ? after : `${before} → ${after}`;
}

/**
 * Split a patch into per-file sections.
 *
 * Anything before the first `diff --git` — `git show`'s message and diffstat —
 * becomes the preamble, so it keeps its place above the files rather than being
 * folded into the first one.
 */
function splitPatch(lines: string[]): { preamble: string[]; files: PatchFile[] } {
  const preamble: string[] = [];
  const files: PatchFile[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("diff --git ")) {
      files.push({
        key: index,
        label: fileLabelOf(line),
        path: diffHeaderPath(line),
        lines: [line],
        added: 0,
        removed: 0,
      });
      continue;
    }
    const current = files[files.length - 1];
    if (current === undefined) {
      preamble.push(line);
      continue;
    }
    current.lines.push(line);
    // `+++`/`---` are the file headers, not changed lines; counting them would
    // add a phantom +1/-1 to every file in the patch.
    if (line.startsWith("+") && !line.startsWith("+++")) current.added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) current.removed += 1;
  }
  return { preamble, files };
}

/**
 * Colourised diff lines, one DOM node each.
 *
 * Given a language, the text of every content line is syntax-highlighted too;
 * the stylesheet then tints the row by side and leaves the words their colours.
 */
const DiffLines = memo(function DiffLines({
  lines,
  language = null,
}: {
  lines: string[];
  language?: string | null;
}) {
  const rendered = useMemo(() => highlightDiff(lines, language), [lines, language]);
  return (
    <>
      {rendered.map((nodes, index) => (
        <div key={index} className={diffLineClass(lines[index])}>
          {/* An empty div has no height, and a blank diff line still needs its row. */}
          {lines[index] === "" ? " " : nodes}
        </div>
      ))}
    </>
  );
});

/** Grammar for a file named in a patch, or null when the name says nothing. */
const languageForPatchPath = (path: string | null): string | null =>
  path === null ? null : languageForPath(path);

export const DiffView = memo(function DiffView({ patch }: { patch: string }) {
  const menu = useMenu();
  /** Right-click anywhere in a patch: take the whole thing, or the selection. */
  const patchMenu = useCallback(
    (): MenuEntry[] => [
      { label: "Copy Whole Patch", run: () => void copyText(patch) },
      "separator",
      "editing",
    ],
    [patch],
  );
  // Split and cap once per patch, not once per parent render — patches reach
  // thousands of lines, each with its own class computation.
  const { preamble, files, flat, flatLanguage, hidden, cutNote } = useMemo(() => {
    const lines = patch.split("\n");
    // The last element is the artefact of the trailing newline, so the marker,
    // when present, is the one before it.
    const lastIndex = lines[lines.length - 1] === "" ? lines.length - 2 : lines.length - 1;
    let cutNote: string | null = null;
    if (lastIndex >= 0 && lines[lastIndex].startsWith(PATCH_CUT_MARKER)) {
      cutNote = lines[lastIndex];
      lines.length = lastIndex; // reported in the footer, not colourised as a diff line
    }
    const shown = lines.slice(0, MAX_DIFF_LINES);
    const hidden = lines.length - shown.length;
    const { preamble, files } = splitPatch(shown);
    // Not a patch at all — an error string, or `(no textual diff)`. Nothing to
    // section, so render it as it came.
    // A patch without git's own headers (`diff -u`) still names its file on the
    // `+++` line, which is enough to pick a grammar for the whole thing.
    const header = shown.find((line) => line.startsWith("+++ ") || line.startsWith("--- "));
    const flatLanguage =
      header === undefined ? null : languageForPatchPath(diffFileHeaderPath(header));
    return files.length === 0
      ? { preamble: [], files: [], flat: shown, flatLanguage, hidden, cutNote }
      : { preamble, files, flat: null, flatLanguage: null, hidden, cutNote };
  }, [patch]);

  /**
   * Files the user has toggled away from the default. Keyed by section, so
   * collapsing one file does not disturb the rest, and reset per patch — the
   * keys are line offsets and mean nothing in the next one.
   */
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  useEffect(() => setToggled({}), [patch]);
  const defaultOpen = files.length <= AUTO_EXPAND_FILES;

  const footer =
    hidden > 0 || cutNote !== null ? (
      <div className="diff-meta">
        {hidden > 0
          ? `… truncated, ${hidden.toLocaleString()} more line${hidden === 1 ? "" : "s"}` +
            // The backend already dropped an unknown amount, so `hidden` is not
            // the whole remainder; say so instead of printing a second number.
            (cutNote !== null ? " of an already capped patch" : "")
          : cutNote}
      </div>
    ) : null;

  if (flat !== null) {
    return (
      <pre
        className="diff-view selectable"
        onContextMenu={(event) => menu.openContextMenu(event, patchMenu())}
      >
        <DiffLines lines={flat} language={flatLanguage} />
        {footer}
      </pre>
    );
  }

  return (
    <div
      className="diff-view-sections"
      onContextMenu={(event) => menu.openContextMenu(event, patchMenu())}
    >
      {preamble.length > 0 && (
        <pre className="diff-view selectable diff-preamble">
          <DiffLines lines={preamble} />
        </pre>
      )}
      {files.length > 1 && (
        <div className="diff-file-actions">
          <button
            className="toggle-button"
            onClick={() =>
              setToggled(Object.fromEntries(files.map((file) => [file.key, !defaultOpen])))
            }
          >
            {defaultOpen ? "Collapse all" : "Expand all"}
          </button>
          <span className="count">
            {files.length} file{files.length === 1 ? "" : "s"}
          </span>
        </div>
      )}
      {files.map((file) => {
        const open = toggled[file.key] ?? defaultOpen;
        return (
          <div className="diff-file" key={file.key}>
            <div
              className="diff-file-head"
              onClick={() => setToggled((current) => ({ ...current, [file.key]: !open }))}
              title={file.label}
            >
              <span className="twisty">{open ? "▾" : "▸"}</span>
              <span className="diff-file-name">{file.label}</span>
              {file.added > 0 && <span className="diff-add">+{file.added}</span>}
              {file.removed > 0 && <span className="diff-del">−{file.removed}</span>}
            </div>
            {open && (
              <pre className="diff-view selectable">
                <DiffLines lines={file.lines} language={languageForPatchPath(file.path)} />
              </pre>
            )}
          </div>
        );
      })}
      {footer}
    </div>
  );
});

/* ---------- diffs synthesised from a tool call ---------- */

/**
 * Longest side an LCS diff is computed for.
 *
 * The table is `before × after` cells, so this bounds it at ~160k — nothing next
 * to a render, while an `Edit` rewriting a whole generated file stays cheap. Past
 * it the two sides are shown whole instead, which is what the raw input showed
 * anyway.
 */
const LCS_LINE_CAP = 400;

/** Prefixed lines, ready for `diffLineClass`. */
function lineDiff(before: string[], after: string[]): string[] {
  if (before.length > LCS_LINE_CAP || after.length > LCS_LINE_CAP) {
    return [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)];
  }
  const rows = before.length;
  const columns = after.length;
  const stride = columns + 1;
  // Suffix LCS lengths: `table[i * stride + j]` is the LCS of `before[i..]` and
  // `after[j..]`, which lets the walk below run forwards and keep line order.
  const table = new Uint32Array((rows + 1) * stride);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      table[i * stride + j] =
        before[i] === after[j]
          ? table[(i + 1) * stride + j + 1] + 1
          : Math.max(table[(i + 1) * stride + j], table[i * stride + j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (before[i] === after[j]) {
      out.push(` ${before[i]}`);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * stride + j] >= table[i * stride + j + 1]) {
      out.push(`-${before[i]}`);
      i += 1;
    } else {
      out.push(`+${after[j]}`);
      j += 1;
    }
  }
  while (i < rows) out.push(`-${before[i++]}`);
  while (j < columns) out.push(`+${after[j++]}`);
  return out;
}

/** `""` splits to `[""]`, which would show as a spurious blank changed line. */
function splitSide(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

const asString = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/**
 * Render an edit-shaped tool input as a diff, or `null` when the input is not
 * one.
 *
 * Returning null is what keeps the caller honest: a shape that does not match —
 * a future tool, or an `Edit` whose arguments are still streaming — falls back
 * to the raw key dump rather than to an empty diff.
 */
export function toolDiffLines(
  name: string,
  input: Record<string, unknown>,
): string[] | null {
  if (name === "Edit") {
    const before = asString(input.old_string);
    const after = asString(input.new_string);
    if (before === null || after === null) return null;
    const lines = lineDiff(splitSide(before), splitSide(after));
    return input.replace_all === true ? ["@@ every occurrence @@", ...lines] : lines;
  }
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    const lines: string[] = [];
    (input.edits as unknown[]).forEach((raw, index) => {
      if (typeof raw !== "object" || raw === null) return;
      const edit = raw as Record<string, unknown>;
      const before = asString(edit.old_string);
      const after = asString(edit.new_string);
      if (before === null || after === null) return;
      lines.push(
        `@@ edit ${index + 1} of ${(input.edits as unknown[]).length}${
          edit.replace_all === true ? ", every occurrence" : ""
        } @@`,
      );
      lines.push(...lineDiff(splitSide(before), splitSide(after)));
    });
    return lines.length > 0 ? lines : null;
  }
  // Write and NotebookEdit carry only the post-image: whatever was there before
  // is not in the frame, so every line is shown as added rather than guessed at.
  const whole =
    name === "Write"
      ? asString(input.content)
      : name === "NotebookEdit"
        ? asString(input.new_source)
        : null;
  if (whole === null) return null;
  return splitSide(whole).map((line) => `+${line}`);
}

/** Diff synthesised from a tool call, for the chat's IN pane. */
export const ToolDiff = memo(function ToolDiff({
  lines,
  language = null,
}: {
  lines: string[];
  /** Grammar of the file being edited, for syntax colour inside the diff. */
  language?: string | null;
}) {
  const shown = lines.length > MAX_DIFF_LINES ? lines.slice(0, MAX_DIFF_LINES) : lines;
  return (
    <pre className="diff-view selectable tool-diff">
      <DiffLines lines={shown} language={language} />
      {shown.length < lines.length && (
        <div className="diff-meta">
          … truncated, {(lines.length - shown.length).toLocaleString()} more lines
        </div>
      )}
    </pre>
  );
});

/* ---------- file editor ---------- */

/**
 * Marker `write_text_file` puts in its error when the file changed underneath.
 * Keep in sync with `workspace.rs`.
 */
const STALE_MARKER = "STALE:";

/**
 * What `read_text` says about a file it will not decode. Keep in sync with
 * `src-tauri/src/workspace.rs`, which is also the only place that produces it.
 */
const BINARY_MARKER = "binary file";

/**
 * Bytes pulled for a hex dump.
 *
 * A page of a file answers "what is this?" — the magic number is in the first
 * row — and the rest is scrolling nobody does. Reading the whole preview budget
 * to throw most of it away would only cost the webview the memory.
 */
const HEX_PREVIEW_BYTES = 64 * 1024;

/** Rows the dump will draw. One DOM row each, so this is the real ceiling. */
const MAX_HEX_ROWS = 4096;

/**
 * Read nothing, keep the stat. What the external-application view wants: the
 * size to print, and none of the bytes it has no way to render.
 */
const STAT_ONLY = 0;

/**
 * The view for a file the editor refuses to open.
 *
 * Deliberately not a mode of `FileView`: nothing here can be edited, and an
 * editor whose save path is reachable with a base64 buffer behind it is one
 * mistake away from writing a mangled file back over a real one. Every route out
 * of this pane hands the file to something else.
 */
const BinaryView = memo(function BinaryView({ path }: { path: string }) {
  const preview = useMemo(() => previewFor(path), [path]);
  const [file, setFile] = useState<FileBytes | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Set when the desktop had nothing to open the file with. */
  const [openFailed, setOpenFailed] = useState(false);
  /** Filled in by the image itself, which is the only thing that knows. */
  const [pixels, setPixels] = useState<{ width: number; height: number } | null>(null);

  const budget =
    preview.kind === "external"
      ? STAT_ONLY
      : preview.kind === "hex"
        ? HEX_PREVIEW_BYTES
        : undefined;

  useEffect(() => {
    const signal = { cancelled: false };
    setFile(null);
    setError(null);
    setOpenFailed(false);
    setPixels(null);
    readFileBytes(path, budget)
      .then((bytes) => {
        if (!signal.cancelled) setFile(bytes);
      })
      .catch((e: unknown) => {
        if (!signal.cancelled) setError(String(e));
      });
    return () => {
      signal.cancelled = true;
    };
  }, [budget, path]);

  const rows = useMemo(
    () =>
      file === null || preview.kind !== "hex"
        ? []
        : hexRows(decodeBase64(file.data), MAX_HEX_ROWS),
    [file, preview.kind],
  );

  if (error !== null) return <div className="empty-note">{error}</div>;
  if (file === null) return <div className="empty-note">Loading…</div>;

  const shown = rows.length * HEX_ROW;
  let note: ReactNode = <span className="count">{formatBytes(file.size)}</span>;
  if (openFailed)
    note = <span className="diff-del">No application is registered for this file.</span>;
  else if (preview.kind === "image" && pixels !== null)
    note = (
      <span className="count">
        {pixels.width} × {pixels.height} · {formatBytes(file.size)}
      </span>
    );
  else if (preview.kind === "hex" && shown < file.size)
    note = (
      <span className="count">
        first {formatBytes(shown)} of {formatBytes(file.size)}
      </span>
    );

  return (
    <div className="editor">
      <div className="editor-bar">
        <span className="editor-path" title={path}>
          {path}
        </span>
        {note}
        <div className="actions">
          <button
            className="toggle-button"
            onClick={() => {
              setOpenFailed(false);
              void openInDefaultApp(path).then((ok) => setOpenFailed(!ok));
            }}
          >
            Open Externally
          </button>
          <button className="toggle-button" onClick={() => void revealPath(path)}>
            Reveal
          </button>
        </div>
      </div>
      <div className="binary-body">
        {preview.kind === "image" &&
          (file.truncated ? (
            <div className="empty-note">
              Image is larger than this pane will load. Open it externally.
            </div>
          ) : (
            <img
              className="binary-image"
              src={`data:${preview.mime};base64,${file.data}`}
              alt={baseName(path)}
              onLoad={(event) =>
                setPixels({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                })
              }
            />
          ))}
        {preview.kind === "external" && (
          <div className="empty-note">
            A {preview.what} — nothing this window renders. Open it externally.
          </div>
        )}
        {preview.kind === "hex" &&
          (rows.length === 0 ? (
            <div className="empty-note">Empty file.</div>
          ) : (
            <div className="binary-hex selectable">
              {rows.map((row) => (
                <div className="binary-hex-row" key={row.offset}>
                  <span className="binary-hex-offset">{row.offset}</span>
                  <span className="binary-hex-bytes">
                    {row.bytes.map((byte, index) => (
                      // Index keys: the row is a fixed sequence of bytes at a fixed
                      // offset, and nothing ever reorders or splices it.
                      <span className="binary-hex-byte" key={index} data-zero={byte === "00"}>
                        {byte}
                      </span>
                    ))}
                  </span>
                  <span className="binary-hex-text">{row.text}</span>
                </div>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
});

/**
 * How often a file beside a session re-reads itself. A tool edit is on screen
 * within this, and an unchanged file costs one read that changes nothing.
 */
const FOLLOW_POLL_MS = 1500;

interface FileViewProps {
  path: string;
  /**
   * Whether this pane is the one on screen.
   *
   * File tabs stay mounted while hidden — an unmount would throw away an unsaved
   * draft on a tab switch — so the window-level shortcut has to be gated, or
   * every open editor would save on one Ctrl+S.
   */
  visible?: boolean;
  /**
   * Whether this pane is the one in front, which owns the keyboard.
   *
   * Differs from `visible` only beside a session in the split: the file is on
   * screen, but Ctrl+S or Ctrl+F typed into the session's composer is not
   * meant for it. Defaults to `visible`.
   */
  front?: boolean;
  /**
   * Re-read the file while it is on screen, not only on window focus.
   *
   * Set beside a session in the split, which is there to watch the session
   * edit this file: the window never loses focus while you do that, so the
   * focus reload alone would leave the buffer stale until you click away.
   */
  follow?: boolean;
  /** Reports unsaved changes upward, so the tab can show a dirty mark. */
  onDirtyChange?: (path: string, dirty: boolean) => void;
  /**
   * Registers a save function while this pane is mounted, so a close-confirm
   * elsewhere can flush the buffer instead of only offering to discard it. It
   * resolves to whether the write landed — a refused save must not be read as
   * permission to close the tab.
   */
  onRegisterSave?: (path: string, save: (() => Promise<boolean>) | null) => void;
  /**
   * Same, for Format Document: the menu bar and the chord both act on the file
   * in front, and the buffer they have to reformat lives in here.
   */
  onRegisterFormat?: (path: string, format: (() => Promise<boolean>) | null) => void;
  /**
   * The match to select, from a search result that was clicked.
   *
   * `nonce` is the trigger, not the position: two clicks on different matches in
   * the same file can carry the same line, and only something that always
   * changes makes the second one move anything.
   */
  reveal?: MatchTarget & { nonce: number };
  /**
   * Opens a patch in a diff tab, for a commit picked out of the blame column.
   *
   * Optional: without it the column still names who wrote each line, it just
   * cannot show what else that commit touched.
   */
  onShowDiff?: (title: string, patch: string) => void;
  /** Opens a file a markdown preview links to. */
  onOpenFile?: (path: string) => void;
}

/** What a file can be shown as besides its source, if anything. */
type PreviewKind = "markdown" | "svg";

function previewKindOf(path: string): PreviewKind | null {
  const name = baseName(path).toLowerCase();
  if (/\.(md|markdown|mdx|mkd)$/.test(name)) return "markdown";
  if (name.endsWith(".svg")) return "svg";
  return null;
}

/** What the find layer shows while the box is closed or empty. */
const NOTHING_FOUND: FindResult = { spans: [], capped: false, error: null };

/** Width of one monospace character in `style`'s font, in px. */
function measureCharWidth(style: CSSStyleDeclaration): number {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return 0;
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return context.measureText("0").width;
}

/** Somewhere typing goes: a field, or a terminal's hidden textarea. */
const isTextField = (element: HTMLElement): boolean =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element.isContentEditable;

/**
 * What the status line has to say, which is the tail of whatever was last done
 * to the buffer. One state rather than one per action: only the most recent of
 * "saved", "formatted" and "refused" is ever worth showing.
 */
type EditorState =
  | { kind: "clean" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "formatting" }
  | { kind: "formatted"; formatter: string; changed: boolean }
  | { kind: "error"; message: string }
  | { kind: "stale" };

/**
 * File viewer and editor.
 *
 * Editing is deliberately plain — a textarea, a gutter, and one save — because
 * the interesting problem here is not the editor but the second writer: claude
 * is editing the same tree, so the mtime the bytes were read at rides along with
 * every save and a save that would clobber someone else's work is refused.
 */
export const FileView = memo(function FileView({
  path,
  visible = true,
  front = visible,
  follow = false,
  onDirtyChange,
  onRegisterSave,
  onRegisterFormat,
  reveal,
  onShowDiff,
  onOpenFile,
}: FileViewProps) {
  const menu = useMenu();
  const previewKind = useMemo(() => previewKindOf(path), [path]);
  /**
   * Rendered rather than source. Seeded from the last choice made with the
   * button; a find or a search jump drops back to source without changing it,
   * since both work on the text.
   */
  const [previewOn, setPreviewOn] = useState(() => readBoolean(KEYS.prefs.filePreview, true));
  const previewing = previewKind !== null && previewOn;
  const togglePreview = useCallback(() => {
    setPreviewOn((on) => {
      writeBoolean(KEYS.prefs.filePreview, !on);
      return !on;
    });
  }, []);
  /** What is on disk, as far as this pane knows. */
  const [saved, setSaved] = useState<{ text: string; modifiedMs: number } | null>(null);
  /**
   * The file is not UTF-8, so the buffer has U+FFFD where its bytes were.
   * Read-only: a save would make every one of those permanent.
   */
  const [lossy, setLossy] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<EditorState>({ kind: "clean" });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const blameRef = useRef<HTMLDivElement | null>(null);

  /** Who last touched each line, and why the column may have nothing to say. */
  const [blame, setBlame] = useState<Blame | null>(null);
  const [blameError, setBlameError] = useState<string | null>(null);
  // The switch is shared by every mounted editor — see `lib/blame.ts`. The
  // version is the snapshot and the value is read alongside it, as in
  // `editorFacts`.
  useSyncExternalStore(subscribeBlame, blameVersion, blameVersion);
  const blameOn = blameShown();

  const dirty = saved !== null && draft !== saved.text;

  /**
   * The path the tab shows now. A tab's path changes in place, so a read
   * started for the old one can land after the switch; checked before any
   * result is applied, or file A's bytes would sit in file B's buffer and the
   * next save would write them there.
   */
  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);

  const load = useCallback(
    async (signal?: { cancelled: boolean }) => {
      try {
        const file = await readTextFileMeta(path);
        if (signal?.cancelled || pathRef.current !== path) return;
        setSaved({ text: file.content, modifiedMs: file.modifiedMs });
        setDraft(file.content);
        setLossy(file.lossy);
        setError(null);
        setState({ kind: "clean" });
      } catch (e) {
        if (signal?.cancelled || pathRef.current !== path) return;
        setError(String(e));
      }
    },
    [path],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    setSaved(null);
    setDraft("");
    setLossy(false);
    setError(null);
    setState({ kind: "clean" });
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  /**
   * Save, resolving once the write has landed.
   *
   * `force` drops the mtime check, which is only reachable from the button the
   * stale banner offers — the point of the check is that nothing else can skip
   * it silently.
   */
  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (saved === null || lossy) return false;
      const text = draft;
      setState({ kind: "saving" });
      try {
        const modifiedMs = await writeTextFile(
          path,
          text,
          force ? undefined : saved.modifiedMs,
        );
        // Written to the right file either way; only the buffer has moved on.
        if (pathRef.current !== path) return true;
        setSaved({ text, modifiedMs });
        setState({ kind: "saved" });
        return true;
      } catch (e) {
        if (pathRef.current !== path) return false;
        const message = String(e);
        setState(message.includes(STALE_MARKER) ? { kind: "stale" } : { kind: "error", message });
        return false;
      }
    },
    [draft, lossy, path, saved],
  );

  /**
   * Reformat the buffer with whatever formatter the repo uses.
   *
   * Applied through the textarea rather than through `setDraft`, for the reason
   * the Tab handler below reaches for `execCommand` too: assigning `value` throws
   * away the native undo stack, and a format that cannot be taken back with
   * Ctrl+Z is one nobody runs on a file they care about.
   *
   * Nothing here writes: the backend formats text into text, so the draft stays
   * a draft and the mtime a save has to carry is still the one the file was read
   * at. Whether the result is saved is the same decision it was before.
   */
  const format = useCallback(async (): Promise<boolean> => {
    const field = textareaRef.current;
    // The field's own value, not `draft`: a keystroke in the same tick as this
    // call has reached the DOM but not yet the state.
    const before = field?.value ?? draft;
    setState({ kind: "formatting" });
    let result;
    try {
      result = await formatText(path, before);
    } catch (e) {
      if (pathRef.current !== path) return false;
      // No formatter installed for this file type arrives here too. It is a note
      // rather than a failure, and reads as one in the status line.
      setState({ kind: "error", message: String(e) });
      return false;
    }
    // The old file's text, formatted, must not land in the new file's buffer.
    if (pathRef.current !== path) return false;
    if (result.changed) {
      if (field) {
        // The caret keeps its offset, which after a reflow is near where it was
        // rather than exactly on it — enough to not lose your place in a long
        // file, and the scroll position does the rest.
        const caret = field.selectionStart ?? 0;
        const { scrollTop, scrollLeft } = field;
        field.focus();
        field.setSelectionRange(0, field.value.length);
        if (!document.execCommand("insertText", false, result.text)) {
          field.value = result.text;
          setDraft(result.text);
        }
        const clamped = Math.min(caret, field.value.length);
        field.setSelectionRange(clamped, clamped);
        field.scrollTop = scrollTop;
        field.scrollLeft = scrollLeft;
      } else {
        setDraft(result.text);
      }
    }
    setState({ kind: "formatted", formatter: result.formatter, changed: result.changed });
    return true;
  }, [draft, path]);

  /** Latest save and format, for listeners and for the parent's registration. */
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);
  const formatRef = useRef(format);
  useEffect(() => {
    formatRef.current = format;
  }, [format]);

  useEffect(() => {
    onDirtyChange?.(path, dirty);
  }, [dirty, onDirtyChange, path]);

  // Unmounting means the tab is gone or another one is in front; either way the
  // dirty mark and the save hook must not outlive the buffer they describe.
  useEffect(
    () => () => {
      onDirtyChange?.(path, false);
      onRegisterSave?.(path, null);
      onRegisterFormat?.(path, null);
    },
    [onDirtyChange, onRegisterFormat, onRegisterSave, path],
  );

  useEffect(() => {
    onRegisterSave?.(path, () => saveRef.current(false));
    onRegisterFormat?.(path, () => formatRef.current());
  }, [onRegisterFormat, onRegisterSave, path]);

  // Ctrl+S from anywhere in the window, not only from inside the textarea, so
  // the shortcut works with the cursor parked on the gutter or the toolbar.
  useEffect(() => {
    if (!front) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "s" || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      event.preventDefault();
      void saveRef.current(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [front]);

  /** Read inside the focus handler below, which must see the live buffer. */
  const savedRef = useRef(saved);
  const draftRef = useRef(draft);
  useEffect(() => {
    savedRef.current = saved;
    draftRef.current = draft;
  }, [draft, saved]);

  /** The find layer, scrolled with the others. */
  const findLayerRef = useRef<HTMLPreElement | null>(null);
  /**
   * Mounts already scrolled to where the textarea is. The layer comes and goes
   * with the matches, and one that appears mid-file from an edit would sit at
   * the top until the next scroll.
   */
  const attachFindLayer = useCallback((layer: HTMLPreElement | null) => {
    findLayerRef.current = layer;
    const field = textareaRef.current;
    if (!layer || !field) return;
    layer.scrollTop = field.scrollTop;
    layer.scrollLeft = field.scrollLeft;
  }, []);

  /**
   * Put every layer beside the textarea where the textarea is.
   *
   * Called from its scroll handler and straight after a programmatic scroll,
   * which may or may not reach that handler before the next paint.
   */
  const syncLayers = useCallback((scrollTop: number, scrollLeft: number) => {
    if (gutterRef.current) gutterRef.current.scrollTop = scrollTop;
    if (blameRef.current) blameRef.current.scrollTop = scrollTop;
    for (const layer of [highlightRef.current, findLayerRef.current]) {
      if (!layer) continue;
      layer.scrollTop = scrollTop;
      layer.scrollLeft = scrollLeft;
    }
  }, []);

  /**
   * Scroll `span` into view.
   *
   * `always` puts its line a third down whether or not it was showing, which is
   * what a jump from the search pane wants: you came from somewhere else and the
   * lines above are context. Stepping through Ctrl+F matches only scrolls when
   * the next one is off screen, or the view would lurch on every Enter.
   */
  const scrollToSpan = useCallback(
    (span: Span, always: boolean) => {
      const field = textareaRef.current;
      if (!field) return;
      const { line, lineStart, lineCount } = linePosition(field.value, span.start);

      const style = getComputedStyle(field);
      // `line-height: 1.5` on a 12px font computes to a px value; `normal` would
      // not, and a NaN scrollTop silently leaves the view where it was.
      const lineHeight = Number.parseFloat(style.lineHeight) || 18;
      const padTop = Number.parseFloat(style.paddingTop) || 0;
      const padBottom = Number.parseFloat(style.paddingBottom) || 0;
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      // That computed height is only what was asked for. Under a webview zoom
      // WebKit lays each line out a fraction shorter, and a target multiplied
      // out from the asked-for height walks away from the match line by line.
      const pitch = linePitch(field, padTop + padBottom, lineCount, lineHeight);
      const lineTop = padTop + line * pitch;
      const top = revealOffset(lineTop, lineTop + pitch, field.scrollTop, field.clientHeight, always);

      // Monospace, so a column is a fixed width. Tabs make this approximate,
      // which only costs a scroll that lands a little short.
      const charWidth = measureCharWidth(style) || 7;
      const x = padLeft + (span.start - lineStart) * charWidth;
      const xEnd = padLeft + (span.end - lineStart) * charWidth;
      const left = revealOffset(x, xEnd, field.scrollLeft, field.clientWidth);

      field.scrollTop = top;
      field.scrollLeft = left;
      syncLayers(field.scrollTop, field.scrollLeft);
      // Once more after the engine's own reveal of the new selection, which
      // WebKit may run at the next layout and without a scroll event we see.
      requestAnimationFrame(() => syncLayers(field.scrollTop, field.scrollLeft));
    },
    [syncLayers],
  );

  /** The `nonce` already acted on, so a save cannot re-trigger an old jump. */
  const revealedRef = useRef(0);

  /**
   * Select the match a search result named.
   *
   * Waits on `saved`: a freshly opened tab mounts with an empty buffer and the
   * read is a round trip, so the jump has to happen when the text arrives rather
   * than when the click did. The match itself is selected — coming from a list
   * of matches, seeing *which* text matched is the point.
   */
  useEffect(() => {
    if (!reveal || saved === null) return;
    if (revealedRef.current === reveal.nonce) return;
    // A match is a place in the source; the effect runs again once it shows.
    if (previewing) {
      setPreviewOn(false);
      return;
    }
    const field = textareaRef.current;
    if (!field) return;
    revealedRef.current = reveal.nonce;

    // The field, not what is on disk: this is where the caret is going, and a
    // dirty buffer is what the reader is looking at. The sweep read the disk,
    // so `locateMatch` re-finds the text when the two have drifted apart. Not
    // the draft either, whose CRLFs the field does not have.
    const span = locateMatch(field.value, reveal);
    field.focus();
    field.setSelectionRange(span.start, span.end);
    scrollToSpan(span, true);
  }, [reveal, saved, scrollToSpan, previewing]);

  /* ---------- find in file ---------- */

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findRegex, setFindRegex] = useState(false);
  /** Which match is current. Clamped on read: an edit can shrink the list. */
  const [findIndex, setFindIndex] = useState(-1);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Off the deferred draft, like the highlighter, so typing with the box open
  // does not re-scan the file per keystroke. Searched as the field holds it, so
  // a match's offsets select the same text there in a CRLF file too.
  const deferredDraft = useDeferredValue(draft);
  const findText = useMemo(
    () => (findOpen ? asFieldText(deferredDraft) : ""),
    [deferredDraft, findOpen],
  );
  const found = useMemo<FindResult>(
    () =>
      findOpen
        ? findAll(findText, findQuery, { caseSensitive: findCase, regex: findRegex })
        : NOTHING_FOUND,
    [findText, findOpen, findQuery, findCase, findRegex],
  );
  const current = found.spans.length === 0 ? -1 : Math.min(findIndex, found.spans.length - 1);

  /** Make match `index` current: select it in the textarea and bring it into view. */
  const selectFound = useCallback(
    (spans: Span[], index: number) => {
      setFindIndex(index);
      const field = textareaRef.current;
      if (!field || index < 0) return;
      // Selected without focus, so the box keeps the caret. The find layer
      // paints the current match, since an unfocused selection may not show.
      field.setSelectionRange(spans[index].start, spans[index].end);
      scrollToSpan(spans[index], false);
    },
    [scrollToSpan],
  );

  // A new query lands on the first match from the caret, as every editor's find
  // box does. Keyed on the query and toggles only: an edit to the buffer also
  // changes `found`, and must not pull the caret away from the edit.
  useEffect(() => {
    if (!findOpen) return;
    const caret = textareaRef.current?.selectionStart ?? 0;
    selectFound(found.spans, nearestFrom(found.spans, caret));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, findQuery, findCase, findRegex]);

  const stepFound = useCallback(
    (delta: 1 | -1) => {
      const count = found.spans.length;
      if (count === 0) return;
      const from = current < 0 ? (delta === 1 ? -1 : 0) : current;
      selectFound(found.spans, (from + delta + count) % count);
    },
    [found.spans, current, selectFound],
  );

  /** Close the box and hand the caret back, on the current match. */
  const closeFind = useCallback(() => {
    setFindOpen(false);
    const field = textareaRef.current;
    if (!field) return;
    field.focus();
    if (current >= 0) {
      field.setSelectionRange(found.spans[current].start, found.spans[current].end);
    }
  }, [current, found.spans]);

  // Ctrl+F while this file is in front. Not from another text field: the chat
  // composer or a terminal beside the editor has its own use for the keys, and
  // whoever is typing there did not mean this file.
  useEffect(() => {
    if (!front) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchChord(CHORD.find, event)) return;
      const active = document.activeElement;
      const inEditor = active !== null && rootRef.current?.contains(active) === true;
      if (!inEditor && active instanceof HTMLElement && isTextField(active)) return;
      event.preventDefault();
      // A one-line selection is what you meant to look for.
      const field = textareaRef.current;
      if (field && field.selectionEnd > field.selectionStart) {
        const picked = field.value.slice(field.selectionStart, field.selectionEnd);
        if (!picked.includes("\n")) setFindQuery(picked);
      }
      setPreviewOn(false);
      setFindOpen(true);
      requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [front]);

  /*
   * The find layer's content: the buffer with every match wrapped.
   *
   * Its text is transparent and it sits over the coloured copy, so only the
   * marks show — the same trick the textarea plays over the highlighter.
   */
  const findNodes = useMemo(() => {
    if (!findOpen || found.spans.length === 0) return null;
    const nodes: ReactNode[] = [];
    let at = 0;
    found.spans.forEach((span, index) => {
      if (span.start > at) nodes.push(findText.slice(at, span.start));
      nodes.push(
        <mark key={span.start} className="find-hit" data-current={index === current}>
          {findText.slice(span.start, span.end)}
        </mark>,
      );
      at = span.end;
    });
    nodes.push(findText.slice(at));
    return nodes;
  }, [findOpen, found.spans, current, findText]);

  // Reload when the window regains focus and nothing local would be lost:
  // claude edits these files, and a stale buffer that only says so at save time
  // is worse than one that quietly caught up. With `follow`, also on a timer.
  useEffect(() => {
    if (!visible || dirty) return;
    const signal = { cancelled: false };
    const onFocus = () => {
      void readTextFileMeta(path)
        .then((file) => {
          if (signal.cancelled || pathRef.current !== path) return;
          const current = savedRef.current;
          if (current === null || current.modifiedMs === file.modifiedMs) return;
          // Re-checked here, not only in the effect's guard: the read is a round
          // trip, and a keystroke landing inside it must not have its edit
          // replaced by what was on disk before it.
          if (draftRef.current !== current.text) return;
          setSaved({ text: file.content, modifiedMs: file.modifiedMs });
          setDraft(file.content);
          setLossy(file.lossy);
          setState({ kind: "clean" });
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    const timer = follow ? window.setInterval(onFocus, FOLLOW_POLL_MS) : undefined;
    return () => {
      signal.cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [dirty, follow, path, visible]);

  /**
   * Typing invalidates the note the status line is showing.
   *
   * Only the format note: "Saved" is already gated on the buffer being clean,
   * and an error is what you came back to read.
   */
  const onDraftChange = useCallback((event: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(event.target.value);
    setState((current) => (current.kind === "formatted" ? { kind: "clean" } : current));
  }, []);

  /** Tab indents instead of leaving the field; Escape closes an open find box. */
  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" && findOpen) {
      event.preventDefault();
      setFindOpen(false);
      return;
    }
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const field = event.currentTarget;
    // `insertText` keeps the native undo stack, which `value = ...` throws away —
    // Ctrl+Z after an indent is the whole point.
    if (!document.execCommand("insertText", false, "  ")) {
      const { selectionStart, selectionEnd, value } = field;
      field.value = `${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`;
      field.selectionStart = field.selectionEnd = selectionStart + 2;
      setDraft(field.value);
    }
  }, [findOpen]);

  /**
   * Right-click in the editor.
   *
   * The editing block comes from the sentinel rather than being rebuilt here, so
   * cut/copy/paste behave the same in this textarea as in every other field.
   */
  const editorMenu = useCallback(
    (): MenuEntry[] => [
      {
        label: "Save",
        accelerator: CHORD.save,
        disabled: !dirty || state.kind === "saving",
        run: () => void save(false),
      },
      {
        label: "Format Document",
        accelerator: CHORD.format,
        disabled: state.kind === "saving" || state.kind === "formatting",
        run: () => void format(),
      },
      {
        label: dirty ? "Revert to Disk" : "Reload from Disk",
        danger: dirty,
        disabled: state.kind === "saving",
        run: () => void load(),
      },
      "separator",
      {
        label: "Show Blame",
        checked: blameOn,
        run: () => setBlameShown(!blameOn),
      },
      previewKind !== null && {
        label: "Show Preview",
        checked: previewing,
        run: togglePreview,
      },
      "separator",
      "editing",
      "separator",
      { label: "Copy Path", run: () => void copyText(path) },
      { label: "Copy File Name", run: () => void copyText(baseName(path)) },
      { label: "Reveal in File Manager", run: () => void revealPath(path) },
      {
        label: "Reveal Containing Folder",
        disabled: parentDir(path) === "",
        run: () => void revealPath(parentDir(path)),
      },
    ],
    [dirty, state.kind, save, format, load, path, blameOn, previewKind, previewing, togglePreview],
  );

  const language = useMemo(() => languageForPath(path), [path]);

  /*
   * Read blame while the column is showing, and re-read it after every write.
   *
   * Keyed on the saved file's mtime, which is what a save and a reload both
   * move: `git blame` describes the file on disk, so the answer is only stale
   * once those bytes change. A draft nobody has saved does not invalidate it —
   * it just shifts which line each answer belongs to, which is what the column
   * says by dimming rather than by re-reading something git cannot see.
   */
  const savedAt = saved?.modifiedMs ?? null;
  useEffect(() => {
    if (!blameOn || savedAt === null) {
      setBlame(null);
      setBlameError(null);
      return;
    }
    let cancelled = false;
    void gitBlame(path)
      .then((next) => {
        if (cancelled) return;
        setBlame(next);
        setBlameError(null);
      })
      .catch((e) => {
        // Not a repo, an untracked file, no git at all. git's own words, in the
        // bar rather than over the file: none of them stops you editing it.
        if (cancelled) return;
        setBlame(null);
        setBlameError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [blameOn, path, savedAt]);

  /** Open what else a blamed commit touched, in a diff tab. */
  const openBlameCommit = useCallback(
    (commit: BlameCommit) => {
      if (!onShowDiff || isUncommitted(commit.sha)) return;
      void gitShow(parentDir(path), commit.sha)
        .then((patch) => onShowDiff(`${commit.shortSha} ${commit.summary}`, patch))
        .catch((e) => setBlameError(String(e)));
    },
    [onShowDiff, path],
  );

  /*
   * The menu api, behind a ref.
   *
   * Its identity changes whenever any menu opens or closes, and the rows below
   * are memoised on their handlers — depending on it directly would rebuild one
   * node per line of the file every time a context menu anywhere is dismissed.
   */
  const menuRef = useRef(menu);
  useEffect(() => {
    menuRef.current = menu;
  }, [menu]);

  const blameMenu = useCallback(
    (commit: BlameCommit): MenuEntry[] => {
      const uncommitted = isUncommitted(commit.sha);
      return [
        { header: uncommitted ? "Not committed yet" : `${commit.shortSha} ${commit.summary}` },
        !uncommitted && {
          label: "View Commit Changes",
          disabled: !onShowDiff,
          run: () => openBlameCommit(commit),
        },
        !uncommitted && "separator",
        !uncommitted && { label: "Copy Commit Hash", run: () => void copyText(commit.sha) },
        !uncommitted && { label: "Copy Short Hash", run: () => void copyText(commit.shortSha) },
        !uncommitted && { label: "Copy Summary", run: () => void copyText(commit.summary) },
        !uncommitted && {
          label: "Copy Author",
          run: () => void copyText(`${commit.author} <${commit.authorEmail}>`),
        },
        "separator",
        { label: "Hide Blame", run: () => setBlameShown(false) },
      ];
    },
    [onShowDiff, openBlameCommit],
  );

  /*
   * The column's rows, built once per blame rather than once per keystroke.
   *
   * Memoised for the same reason the highlighter is: this is one node per line
   * of the file, and typing must not rebuild them. The elements come back
   * identical between renders, so React skips the subtree entirely.
   */
  const blameNodes = useMemo(() => {
    if (blame === null) return null;
    return blameRows(blame).map((row, index) => (
      <div
        key={index}
        className="blame-line"
        data-uncommitted={isUncommitted(row.commit.sha)}
        title={blameTitle(row.commit)}
        onClick={() => openBlameCommit(row.commit)}
        onContextMenu={(event) => menuRef.current.openContextMenu(event, blameMenu(row.commit))}
      >
        {/* Only the first line of a run is labelled: the blank rows under it are
            what make a commit's lines read as one block. */}
        {row.first && (
          <>
            <span className="blame-author">{blameAuthor(row.commit)}</span>
            <span className="blame-age">{blameAge(row.commit.timestamp)}</span>
          </>
        )}
      </div>
    ));
  }, [blame, blameMenu, openBlameCommit]);

  /**
   * Publish the caret row for the status bar.
   *
   * Read off the field rather than out of `draft`: this is called from the same
   * handlers that set `draft`, and the state behind it is one render old.
   */
  const reportFacts = useCallback(() => {
    const field = textareaRef.current;
    if (!field) return;
    publishEditorFacts(factsFor(path, field.value, field.selectionStart ?? 0));
  }, [path]);

  /*
   * Only the pane in front describes itself, and it stops when it leaves.
   *
   * Editors stay mounted when hidden — an unmount would throw away an unsaved
   * draft — so without the gate every open file would be publishing over the
   * others. The clear is keyed on the path for the same reason: two editors
   * changing places both fire, in whichever order React runs them.
   */
  useEffect(() => {
    if (!front) return;
    reportFacts();
    return () => clearEditorFacts(path);
  }, [front, path, reportFacts]);
  // Typing must not wait on the tokeniser: the deferred copy lags behind during
  // a burst of keystrokes and catches up once it stops, so the caret never does.
  const tokens = useMemo(
    () => highlightCode(deferredDraft, language, EDITOR_HIGHLIGHT_MAX),
    [deferredDraft, language],
  );

  const lineCount = useMemo(() => draft.split("\n").length, [draft]);
  const gutter = useMemo(
    () => Array.from({ length: lineCount }, (_, index) => index + 1).join("\n"),
    [lineCount],
  );

  /*
   * Re-sync the layers whenever what they hold changes.
   *
   * A layer's scrollTop is clamped to its content, and the coloured copy is
   * built from the deferred draft: on a freshly opened tab it is still empty
   * when a search jump scrolls, so it pins at the top and stays there, showing
   * line 1 beside a textarea on line 585. Before paint, so it never shows.
   */
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (field) syncLayers(field.scrollTop, field.scrollLeft);
  }, [tokens, gutter, blameNodes, findNodes, syncLayers]);

  // A file the text reader refused is not an error to print — it is a different
  // pane. Everything else it refuses (too large, not a regular file) has no
  // better view to fall back to and stays a note.
  if (error === BINARY_MARKER) return <BinaryView path={path} />;
  if (error !== null) return <div className="empty-note">{error}</div>;
  if (saved === null) return <div className="empty-note">Loading…</div>;

  let status: ReactNode = null;
  if (state.kind === "saving") status = <span className="count">Saving…</span>;
  else if (state.kind === "saved" && !dirty) status = <span className="count">Saved</span>;
  else if (state.kind === "error") status = <span className="diff-del">{state.message}</span>;
  else if (state.kind === "formatting") status = <span className="count">Formatting…</span>;
  else if (state.kind === "formatted")
    status = (
      <span className="count">
        {state.changed
          ? `Formatted with ${state.formatter}`
          : `Already formatted (${state.formatter})`}
      </span>
    );
  else if (dirty) status = <span className="count">Unsaved</span>;

  return (
    <div
      className="editor"
      ref={rootRef}
      onContextMenu={(event) => menu.openContextMenu(event, editorMenu())}
    >
      <div className="editor-bar">
        <span className="editor-path" title={path}>
          {dirty && <span className="editor-dirty">●</span>}
          {path}
        </span>
        {status}
        {/* git's own refusal, kept short in the bar and whole in the hover: an
            untracked file has no history, and that is not an editing error. */}
        {blameOn && blameError !== null && (
          <span className="editor-blame-note" title={blameError}>
            {blameError}
          </span>
        )}
        <div className="actions">
          {previewKind !== null && (
            <button
              className="toggle-button"
              data-active={previewing}
              onClick={togglePreview}
              title={previewing ? "Show the source, to edit it" : "Show it rendered"}
            >
              Preview
            </button>
          )}
          <button
            className="toggle-button"
            data-active={blameOn}
            onClick={() => setBlameShown(!blameOn)}
            title="Who last touched each line, from git blame"
          >
            Blame
          </button>
          <button
            className="toggle-button"
            onClick={() => void format()}
            disabled={state.kind === "saving" || state.kind === "formatting"}
            title={`Reformat with the repo's own formatter (${CHORD.format})`}
          >
            Format
          </button>
          <button
            className="toggle-button"
            onClick={() => void save(false)}
            disabled={!dirty || state.kind === "saving"}
            title="Ctrl+S"
          >
            Save
          </button>
          <button
            className="toggle-button"
            onClick={() => void load()}
            disabled={state.kind === "saving"}
            title={dirty ? "Discard changes and re-read from disk" : "Re-read from disk"}
          >
            {dirty ? "Revert" : "Reload"}
          </button>
        </div>
      </div>
      {lossy && (
        <div className="editor-conflict">
          <span>Not UTF-8 text: shown with � where its bytes could not be decoded, and read-only so a save cannot make that permanent.</span>
        </div>
      )}
      {state.kind === "stale" && (
        <div className="editor-conflict">
          <span>Changed on disk since it was opened — probably by claude.</span>
          <button className="toggle-button" onClick={() => void load()}>
            Discard mine, reload
          </button>
          <button className="toggle-button" onClick={() => void save(true)}>
            Overwrite anyway
          </button>
        </div>
      )}
      {findOpen && (
        <div className="editor-find-bar">
          <input
            ref={findInputRef}
            className="search-input"
            value={findQuery}
            placeholder="Find in file"
            spellCheck={false}
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeFind();
              } else if (event.key === "Enter") {
                event.preventDefault();
                stepFound(event.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className="count" data-error={found.error !== null} title={found.error ?? undefined}>
            {found.error !== null
              ? "invalid regex"
              : findQuery === ""
                ? ""
                : found.spans.length === 0
                  ? "no results"
                  : `${current + 1} of ${found.spans.length}${found.capped ? "+" : ""}`}
          </span>
          <button
            className="toggle-button"
            data-active={findCase}
            onClick={() => setFindCase((v) => !v)}
            title="Match case"
          >
            Aa
          </button>
          <button
            className="toggle-button"
            data-active={findRegex}
            onClick={() => setFindRegex((v) => !v)}
            title="Regular expression"
          >
            .*
          </button>
          <button
            className="toggle-button"
            onClick={() => stepFound(-1)}
            disabled={found.spans.length === 0}
            title="Previous match (Shift+Enter)"
          >
            ↑
          </button>
          <button
            className="toggle-button"
            onClick={() => stepFound(1)}
            disabled={found.spans.length === 0}
            title="Next match (Enter)"
          >
            ↓
          </button>
          <button className="toggle-button" onClick={closeFind} title="Close (Escape)">
            ×
          </button>
        </div>
      )}
      {previewing && (
        <div className="editor-preview selectable">
          {previewKind === "markdown" ? (
            <Markdown onOpenFile={onOpenFile} baseDir={parentDir(path) || "/"}>
              {deferredDraft}
            </Markdown>
          ) : (
            <img
              className="editor-preview-image"
              alt={baseName(path)}
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(deferredDraft)}`}
            />
          )}
        </div>
      )}
      {/* Kept mounted under the preview: the draft, its undo stack and the
          caret all live in the textarea. */}
      <div className="editor-body" style={previewing ? { display: "none" } : undefined}>
        {/* Left of the line numbers, as `git gui blame` puts it, and its own
            scroller driven from the textarea — the same arrangement the gutter
            uses, and for the same reason. Dimmed while the buffer is dirty:
            blame describes the file on disk, so an unsaved insertion above a
            line means these names are one or more rows out. */}
        {blameOn && blameNodes !== null && (
          <div
            className="editor-blame"
            ref={blameRef}
            data-stale={dirty}
            title={
              dirty
                ? "Blame is from the file on disk — unsaved edits shift which line each name belongs to"
                : undefined
            }
          >
            {blameNodes}
          </div>
        )}
        <div className="editor-gutter" ref={gutterRef} aria-hidden>
          {gutter}
        </div>
        <div className="editor-code">
          {/* The coloured copy of the buffer, painted under a textarea whose own
              text is transparent. The textarea stays the only thing focus,
              selection and the caret ever touch, so none of the editing
              behaviour is reimplemented here. */}
          <pre className="editor-highlight hljs" aria-hidden ref={highlightRef}>
            {tokens}
            {/* A <pre> swallows one trailing newline; the textarea shows it, and
                without this the last line drifts out of step with the gutter. */}
            {"\n"}
          </pre>
          {findNodes !== null && (
            <pre className="editor-highlight editor-find" aria-hidden ref={attachFindLayer}>
              {findNodes}
              {"\n"}
            </pre>
          )}
          <textarea
            ref={textareaRef}
            className="editor-input selectable"
            value={draft}
            readOnly={lossy}
            spellCheck={false}
            wrap="off"
            onChange={(event) => {
              onDraftChange(event);
              reportFacts();
            }}
            onKeyDown={onKeyDown}
            // Caret moves that are not edits: a click, an arrow key, a selection.
            onSelect={reportFacts}
            // The gutter and the highlight layer are separate scrollers driven
            // from here; neither has a scrollbar of its own and neither can
            // drift out of step with the text it sits beside.
            onScroll={(event) =>
              syncLayers(event.currentTarget.scrollTop, event.currentTarget.scrollLeft)
            }
          />
        </div>
      </div>
    </div>
  );
});
