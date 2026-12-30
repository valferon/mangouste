import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { copyText } from "../lib/editing";
import { highlightDiff, languageForPath } from "../lib/highlight";
import { diffFileHeaderPath, diffHeaderPath, diffLineClass } from "../lib/diff";
import { useMenu, type MenuEntry } from "../lib/menu";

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
