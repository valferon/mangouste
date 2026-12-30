/**
 * The palette: repos and files, commands, and lines, in one box.
 *
 * Ctrl+P, Ctrl+Shift+P and Ctrl+G open the same thing with a different prefix
 * already typed, so a wrong guess is a keystroke away from the right one.
 */

import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Command } from "../lib/commands";
import { fileGlyph } from "../lib/fileIcons";
import { CheckIcon, ChevronRightIcon, RepoIcon } from "../lib/icons";
import { listFiles } from "../lib/ipc";
import { formatChord } from "../lib/keybindings";
import { baseName, relativePath } from "../lib/paths";
import { parsePaletteQuery } from "../lib/paletteQuery";
import { commandTitle, paletteRows, type PaletteRow, type PaletteSource, type Range } from "../lib/paletteRows";
import { noteCommandUsed, recentCommands } from "../lib/recentCommands";
import { relativeAge, wantsNewWindow, type RepoEntry } from "../lib/repoEntries";

interface PaletteProps {
  /** What is already typed when it opens: "", ">" or ":". */
  initial: string;
  repos: RepoEntry[];
  commands: readonly Command[];
  /** The repo whose files are offered, or null with none open. */
  root: string | null;
  /** Absolute paths of the files with a tab. */
  openFiles: readonly string[];
  hasActiveFile: boolean;
  onPickRepo: (path: string) => void;
  /** Open the repo in a new window instead of switching this one. */
  onPickNewWindow: (path: string) => void;
  onOpenFile: (path: string, line: number | null, column: number | null) => void;
  onGoToLine: (line: number, column: number | null) => void;
  onClose: () => void;
}

/** `text` with the matched characters picked out. `offset` is where it starts in what was matched. */
function Marked({ text, ranges, offset = 0 }: { text: string; ranges: Range[]; offset?: number }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    const from = Math.max(start - offset, at);
    const to = Math.min(end - offset, text.length);
    if (to <= from) continue;
    if (from > at) parts.push(text.slice(at, from));
    parts.push(<b key={from}>{text.slice(from, to)}</b>);
    at = to;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/** The last list read for a repo, shown at once on the next open while it is read again. */
let lastFiles: { root: string; files: string[] } | null = null;

function useRepoFiles(root: string | null): { files: readonly string[]; error: string | null; reading: boolean } {
  const [state, setState] = useState(() => ({
    files: lastFiles && lastFiles.root === root ? lastFiles.files : [],
    error: null as string | null,
    reading: root !== null,
  }));
  useEffect(() => {
    if (root === null) return;
    let cancelled = false;
    listFiles(root)
      .then((files) => {
        lastFiles = { root, files };
        if (!cancelled) setState({ files, error: null, reading: false });
      })
      .catch((e) => {
        if (!cancelled) setState((current) => ({ ...current, error: String(e), reading: false }));
      });
    return () => {
      cancelled = true;
    };
  }, [root]);
  return state;
}

const PLACEHOLDER = "Open a repo or file. > for commands, : for a line";

const HINT = {
  open: "Enter to open. Shift+Enter or Ctrl+click opens a repo in a new window.",
  command: "Enter to run.",
  line: "Type a line number, or line:column.",
} as const;

export function Palette(props: PaletteProps) {
  const { initial, repos, commands, root, openFiles, hasActiveFile, onClose } = props;
  const [query, setQuery] = useState(initial);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { files, error, reading } = useRepoFiles(root);

  // Whatever had the focus gets it back: a command such as Undo is about the
  // editor it was called over, and Escape should leave you typing where you were.
  const returnTo = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    const field = inputRef.current;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, []);
  const giveBackFocus = () => {
    const element = returnTo.current;
    if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true });
  };
  const close = () => {
    onClose();
    giveBackFocus();
  };

  const source = useMemo<PaletteSource>(
    () => ({
      repos,
      files,
      openFiles: new Set(root === null ? [] : openFiles.map((path) => relativePath(root, path))),
      repoName: root === null ? "" : baseName(root),
      commands,
      recentCommands: recentCommands(),
      hasActiveFile,
    }),
    [repos, files, openFiles, root, commands, hasActiveFile],
  );

  // Matching sixty thousand paths is not free, and the box must not wait for it.
  const listed = useDeferredValue(query);
  const rows = useMemo(() => paletteRows(source, listed), [source, listed]);
  const { mode } = parsePaletteQuery(query);

  useEffect(() => setCursor(0), [listed]);
  // Keep the highlighted row in view when arrowing past the fold.
  useEffect(() => {
    listRef.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const run = (row: PaletteRow, newWindow: boolean) => {
    switch (row.kind) {
      case "repo":
        (newWindow ? props.onPickNewWindow : props.onPickRepo)(row.repo.path);
        return;
      case "file":
        onClose();
        if (root !== null) props.onOpenFile(`${root}/${row.path}`, row.line, row.column);
        return;
      case "line":
        onClose();
        props.onGoToLine(row.line, row.column);
        return;
      case "command":
        close();
        noteCommandUsed(row.command.id);
        row.command.run();
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[event.key];
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (step !== undefined) {
      event.preventDefault();
      setCursor((at) => Math.max(0, Math.min(at + step, rows.length - 1)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      // The list can be a few keystrokes behind; what Enter opens cannot be.
      const picked = listed === query ? rows[cursor] : paletteRows(source, query)[0];
      if (picked) run(picked, wantsNewWindow(event));
    }
  };

  return (
    <div
      className="quickopen-scrim"
      // Primary button only: a right-click here opens a menu instead of
      // dismissing the palette out from under it.
      onMouseDown={(event) => event.button === 0 && close()}
    >
      <div
        className="quickopen palette"
        onMouseDown={(event) => {
          event.stopPropagation();
          // The field keeps the focus, and with it the arrows and Escape, when a
          // heading, the hint or the gap between two rows is what was clicked.
          if (event.target !== inputRef.current) event.preventDefault();
        }}
      >
        <input
          ref={inputRef}
          value={query}
          placeholder={PLACEHOLDER}
          aria-label="Search repos, files and commands"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
        />
        <div className="palette-list" ref={listRef}>
          {rows.map((row, index) => (
            <div key={row.key}>
              {row.section !== null && row.section !== rows[index - 1]?.section && (
                <div className="palette-section">{row.section}</div>
              )}
              <div
                className="palette-row"
                data-cursor={index === cursor}
                onMouseMove={() => index !== cursor && setCursor(index)}
                onClick={(event) => run(row, wantsNewWindow(event))}
                // Middle click, as on a link.
                onAuxClick={(event) => event.button === 1 && row.kind === "repo" && run(row, true)}
              >
                <RowBody row={row} root={root} onNewWindow={props.onPickNewWindow} />
              </div>
            </div>
          ))}
          {rows.length === 0 && (
            <div className="empty-note">{emptyNote(mode, hasActiveFile, reading, error)}</div>
          )}
        </div>
        <div className="quickopen-hint">{HINT[mode]}</div>
      </div>
    </div>
  );
}

function emptyNote(
  mode: keyof typeof HINT,
  hasActiveFile: boolean,
  reading: boolean,
  error: string | null,
): string {
  if (mode === "command") return "No matching command.";
  if (mode === "line") return hasActiveFile ? "Type a line number." : "No file is in front.";
  if (reading) return "Reading the repo's files…";
  return error === null ? "No matching repo or file." : `Could not list the repo's files: ${error}`;
}

interface RowBodyProps {
  row: PaletteRow;
  root: string | null;
  onNewWindow: (path: string) => void;
}

function RowBody({ row, root, onNewWindow }: RowBodyProps) {
  if (row.kind === "repo") return <RepoBody repo={row.repo} onNewWindow={onNewWindow} />;
  if (row.kind === "file") {
    const name = baseName(row.path);
    const nameAt = row.path.length - name.length;
    const { Icon, tone } = fileGlyph(name);
    return (
      <>
        <span className="tree-glyph" data-tone={tone}>
          <Icon />
        </span>
        <span className="palette-label" title={root === null ? row.path : `${root}/${row.path}`}>
          <Marked text={name} ranges={row.ranges} offset={nameAt} />
        </span>
        <span className="palette-detail">
          <Marked text={row.path.slice(0, Math.max(0, nameAt - 1))} ranges={row.ranges} />
        </span>
        {row.line !== null && <span className="palette-meta">line {row.line}</span>}
      </>
    );
  }
  if (row.kind === "line") {
    return (
      <>
        <span className="tree-glyph">
          <ChevronRightIcon />
        </span>
        <span className="palette-label">
          Go to line {row.line}
          {row.column !== null && `, column ${row.column}`}
        </span>
      </>
    );
  }
  const { command, category, ranges } = row;
  return (
    <>
      <span className="tree-glyph">{command.checked && <CheckIcon />}</span>
      <span className="palette-label">
        <Marked text={commandTitle(category, command.label)} ranges={ranges} />
      </span>
      <span className="palette-detail" />
      {command.chord && <kbd className="palette-chord">{formatChord(command.chord)}</kbd>}
    </>
  );
}

function RepoBody({ repo, onNewWindow }: { repo: RepoEntry; onNewWindow: (path: string) => void }) {
  return (
    <>
      <span className="tree-glyph" data-tone="folder">
        {repo.live > 0 ? <span className="status-dot" data-status="active" /> : <RepoIcon />}
      </span>
      <span className="palette-label" title={repo.path}>
        {repo.label}
      </span>
      {/* LRM first: under the `rtl` that puts the ellipsis on the left, the
          leading "/" is otherwise laid out at the end. */}
      <span className="palette-detail palette-path">{`\u200E${repo.path}`}</span>
      {repo.total > 0 && (
        <span className="palette-meta">
          {repo.total} {repo.total === 1 ? "session" : "sessions"}, {relativeAge(repo.lastActivityMs)}
        </span>
      )}
      <button
        type="button"
        className="palette-new-window"
        title="Open in new window (Shift+Enter)"
        aria-label={`Open ${repo.label} in new window`}
        onClick={(event) => {
          event.stopPropagation();
          onNewWindow(repo.path);
        }}
      >
        ⧉
      </button>
    </>
  );
}
