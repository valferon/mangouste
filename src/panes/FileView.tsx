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
import { EditorState, Text } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { showChangesFrom } from "../editor/changeMarks";
import { openFind } from "../editor/findPanel";
import { loadLanguage, suggestsWhileTyping } from "../editor/languages";
import {
  applyText,
  editorExtensions,
  indentExtension,
  readOnlyExtension,
  richFieldOf,
  slots,
  wrapExtension,
} from "../editor/setup";
import { setBlameShown } from "../lib/blame";
import { matchChord } from "../lib/commands";
import { copyText } from "../lib/editing";
import {
  bufferOf,
  shouldReplace,
  textToWrite,
  writtenBuffer,
  type SavedBuffer,
} from "../lib/editorBuffer";
import {
  clearEditorFacts,
  detectIndent,
  languageName,
  publishEditorFacts,
  type Indent,
} from "../lib/editorFacts";
import {
  formatText,
  gitBaseText,
  readTextFileMeta,
  readTextFileSince,
  revealPath,
  writeTextFile,
} from "../lib/ipc";
import { CHORD } from "../lib/keybindings";
import { locateMatch, type MatchTarget } from "../lib/matchTarget";
import { useMenu, type MenuEntry } from "../lib/menu";
import { baseName, parentDir } from "../lib/paths";
import { KEYS, readBoolean, writeBoolean } from "../lib/persist";
import { registerRichField } from "../lib/richField";
import type { FileText } from "../lib/types";
import { setWordWrap, subscribeWordWrap, wordWrap } from "../lib/wordWrap";
import { BinaryView } from "./BinaryView";
import { FileBar, type EditorNote } from "./FileBar";
import { useBlame } from "./useBlame";
import { Markdown } from "./Markdown";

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
 * How often a file on screen asks whether it was written. A tool edit shows
 * within this, and an unchanged file costs one stat.
 */
const FOLLOW_POLL_MS = 1500;

interface FileViewProps {
  path: string;
  /** The repo the tab belongs to, which the path is shown relative to. */
  root?: string;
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
  /** Moves when the repo's git state may have: a stage, a commit, a pull. */
  refreshToken?: number;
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
   * The jump `nonce` names has been made, so whoever holds it can let it go.
   *
   * Kept, it would be made again by the next pane mounted for this file: a tab
   * closed and reopened from the tree would land on a search from an hour ago.
   */
  onRevealed?: (nonce: number) => void;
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

/** Somewhere typing goes: a field, or a terminal's hidden textarea. */
const isTextField = (element: HTMLElement): boolean =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element.isContentEditable;

/**
 * File viewer and editor.
 *
 * The typing is CodeMirror's (`src/editor/`). What this pane is about is the
 * second writer: claude is editing the same tree, so the mtime the bytes were
 * read at rides along with every save, and a save that would clobber someone
 * else's work is refused.
 *
 * The text lives in the editor and nowhere else. React hears that the buffer
 * became dirty, or stopped being, and not about the keystrokes in between: a
 * copy of the document in state is what used to put a whole-file render behind
 * every character.
 */
export const FileView = memo(function FileView({
  path,
  root,
  visible = true,
  front = visible,
  refreshToken = 0,
  onDirtyChange,
  onRegisterSave,
  onRegisterFormat,
  reveal,
  onRevealed,
  onShowDiff,
  onOpenFile,
}: FileViewProps) {
  const menu = useMenu();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  /**
   * The same editor, for the effects that act on one: null until it is there and
   * again once it is gone. They wait for this and not for the ref, which is set
   * a render earlier, or each would run twice for every file opened.
   */
  const [editor, setEditor] = useState<EditorView | null>(null);

  /** What is on disk, as far as this pane knows. */
  const [saved, setSaved] = useState<SavedBuffer | null>(null);
  const savedRef = useRef<SavedBuffer | null>(null);
  /** The same text as the editor holds it, which compares without copying. */
  const savedDocRef = useRef<Text>(Text.empty);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  /**
   * The file is not UTF-8, so the buffer has U+FFFD where its bytes were.
   * Read-only: a save would make every one of those permanent.
   */
  const [lossy, setLossy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<EditorNote>({ kind: "clean" });
  const indentRef = useRef<Indent>({ kind: "spaces", size: 2 });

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

  const wrap = useSyncExternalStore(subscribeWordWrap, wordWrap, wordWrap);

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

  const text = useCallback(
    () => viewRef.current?.state.doc.toString() ?? savedRef.current?.text ?? "",
    [],
  );

  const markDirty = useCallback((next: boolean) => {
    if (dirtyRef.current === next) return;
    dirtyRef.current = next;
    setDirty(next);
  }, []);

  /** Make `file` what the buffer holds and what it is compared with. */
  const adopt = useCallback(
    (file: FileText) => {
      const buffer = bufferOf(file);
      const view = viewRef.current;
      // By edits, so the caret, the scroll and the folds stay where they were
      // through a rewrite of some other part of the file. Before the new mtime is
      // taken: with it and the old text, a save would pass for up to date and
      // write over what was just read.
      if (view) applyText(view, buffer.text, false);
      savedRef.current = buffer;
      savedDocRef.current = view?.state.doc ?? Text.of(buffer.text.split("\n"));
      indentRef.current = detectIndent(buffer.text);
      if (view) {
        view.dispatch({
          effects: [
            slots.indent.reconfigure(indentExtension(indentRef.current)),
            slots.readOnly.reconfigure(readOnlyExtension(file.lossy)),
          ],
        });
      }
      setSaved(buffer);
      setLossy(file.lossy);
      setError(null);
      setNote({ kind: "clean" });
      markDirty(false);
    },
    [markDirty],
  );

  const load = useCallback(
    async (signal?: { cancelled: boolean }) => {
      try {
        const file = await readTextFileMeta(path);
        if (signal?.cancelled || pathRef.current !== path) return;
        adopt(file);
      } catch (e) {
        if (signal?.cancelled || pathRef.current !== path) return;
        // A re-read that failed takes nothing away. The error on its own in
        // place of the editor would, and with it whatever is not saved.
        if (savedRef.current !== null) setNote({ kind: "error", message: `Not reloaded: ${String(e)}` });
        else setError(String(e));
      }
    },
    [adopt, path],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    savedRef.current = null;
    setSaved(null);
    setLossy(false);
    setError(null);
    setNote({ kind: "clean" });
    markDirty(false);
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load, markDirty]);

  /**
   * Write the buffer, resolving once that has landed.
   *
   * `force` drops the mtime check, which is only reachable from the button the
   * stale banner offers — the point of the check is that nothing else can skip
   * it silently.
   */
  const write = useCallback(
    async (force: boolean): Promise<boolean> => {
      const before = savedRef.current;
      if (before === null || lossy) return false;
      const doc = viewRef.current?.state.doc ?? savedDocRef.current;
      const draft = doc.toString();
      setNote({ kind: "saving" });
      try {
        const modifiedMs = await writeTextFile(
          path,
          textToWrite(before, draft),
          force ? undefined : before.modifiedMs,
        );
        // Written to the right file either way; only the buffer has moved on.
        if (pathRef.current !== path) return true;
        const written = writtenBuffer(before, draft, modifiedMs);
        savedRef.current = written;
        savedDocRef.current = doc;
        setSaved(written);
        // Asked again: a keystroke can land while the write is on its way.
        markDirty(viewRef.current ? !viewRef.current.state.doc.eq(doc) : false);
        setNote({ kind: "saved" });
        return true;
      } catch (e) {
        if (pathRef.current !== path) return false;
        const message = String(e);
        setNote(message.includes(STALE_MARKER) ? { kind: "stale" } : { kind: "error", message });
        return false;
      }
    },
    [lossy, markDirty, path],
  );

  /** The save on its way, if one is. */
  const savingRef = useRef<Promise<boolean> | null>(null);
  /**
   * Save, after any save still on its way.
   *
   * Two at once would both carry the mtime from before the first, and the second
   * would be told the file had changed on disk, by this very window. What it
   * was asked for may be saved by then, and there is nothing to write again.
   */
  const save = useCallback(
    async (force = false): Promise<boolean> => {
      const ahead = savingRef.current;
      const run = (async () => {
        if (ahead !== null && (await ahead) && !dirtyRef.current) return true;
        return write(force);
      })();
      savingRef.current = run;
      try {
        return await run;
      } finally {
        if (savingRef.current === run) savingRef.current = null;
      }
    },
    [write],
  );

  /**
   * Reformat the buffer with whatever formatter the repo uses.
   *
   * One undo step, and only where the text differs, so Ctrl+Z takes it back and
   * the caret stays on the word it was on. Nothing here writes: the draft stays
   * a draft, and whether to save it is the same decision it was before.
   */
  const format = useCallback(async (): Promise<boolean> => {
    if (lossy) return false;
    const before = text();
    setNote({ kind: "formatting" });
    try {
      const result = await formatText(path, before);
      // The old file's text, formatted, must not land in the new file's buffer.
      if (pathRef.current !== path) return false;
      const view = viewRef.current;
      if (view && view.state.doc.toString() !== before) {
        setNote({ kind: "error", message: "The file was edited while it was being formatted." });
        return false;
      }
      if (result.changed && view) applyText(view, result.text.replace(/\r\n?/g, "\n"), true);
      setNote({ kind: "formatted", formatter: result.formatter, changed: result.changed });
      return true;
    } catch (e) {
      if (pathRef.current !== path) return false;
      // No formatter installed for this file type arrives here too. It is a note
      // rather than a failure, and reads as one in the status line.
      setNote({ kind: "error", message: String(e) });
      return false;
    }
  }, [lossy, path, text]);

  /** Latest of each, for listeners and for the parent's registration. */
  const latest = useRef({ save, format });
  useEffect(() => {
    latest.current = { save, format };
  }, [save, format]);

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
    onRegisterSave?.(path, () => latest.current.save(false));
    onRegisterFormat?.(path, () => latest.current.format());
  }, [onRegisterFormat, onRegisterSave, path]);

  /** What the editor's own listeners call, always the latest of each. */
  const handlers = useRef({ eol: "LF" as SavedBuffer["eol"], front });
  useEffect(() => {
    handlers.current = { eol: saved?.eol ?? "LF", front };
  }, [saved?.eol, front]);

  /* ---------- the editor ---------- */

  const language = useMemo(() => languageName(path), [path]);

  /** Publish the caret row for the status bar. Only the pane in front does. */
  const reportFacts = useCallback(() => {
    const view = viewRef.current;
    if (!view || !handlers.current.front) return;
    const { doc, selection } = view.state;
    const line = doc.lineAt(selection.main.head);
    publishEditorFacts({
      path,
      line: line.number,
      column: selection.main.head - line.from + 1,
      eol: handlers.current.eol,
      indent: indentRef.current,
      language,
      selected: selection.ranges.reduce((sum, range) => sum + range.to - range.from, 0),
      carets: selection.ranges.length,
    });
  }, [language, path]);

  const ready = saved !== null && error === null;
  useEffect(() => {
    const host = hostRef.current;
    const buffer = savedRef.current;
    if (!ready || !host || !buffer) return;

    const onUpdate = (update: ViewUpdate) => {
      if (update.docChanged) {
        markDirty(!update.state.doc.eq(savedDocRef.current));
        // Typing invalidates the note about the last format. "Saved" is already
        // gated on the buffer being clean, and an error is what you came back
        // to read.
        setNote((current) => (current.kind === "formatted" ? { kind: "clean" } : current));
      }
      if (update.docChanged || update.selectionSet) reportFacts();
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: buffer.text,
        extensions: editorExtensions({
          indent: indentRef.current,
          readOnly: false,
          wrap: wordWrap(),
          suggest: suggestsWhileTyping(path),
          extra: EditorView.updateListener.of(onUpdate),
        }),
      }),
    });
    viewRef.current = view;
    const unregister = registerRichField(view.dom, richFieldOf(view));
    let gone = false;
    void loadLanguage(path).then((support) => {
      if (!gone && support) view.dispatch({ effects: slots.language.reconfigure(support) });
    });
    setEditor(view);
    return () => {
      gone = true;
      unregister();
      viewRef.current = null;
      setEditor(null);
      view.destroy();
    };
  }, [ready, path, markDirty, reportFacts]);

  useEffect(() => {
    editor?.dispatch({ effects: slots.readOnly.reconfigure(readOnlyExtension(lossy)) });
  }, [lossy, editor]);

  useEffect(() => {
    editor?.dispatch({ effects: slots.wrap.reconfigure(wrapExtension(wrap)) });
  }, [wrap, editor]);

  // An editor laid out while its tab was hidden measured nothing.
  useEffect(() => {
    if (visible && !previewing) editor?.requestMeasure();
  }, [visible, previewing, editor]);

  const savedAt = saved?.modifiedMs ?? null;
  const { blameOn, blameError } = useBlame({ view: editor, savedDocRef, path, savedAt, onShowDiff });

  // What the change marks compare against. Asked again when the file is written
  // and when git may have moved, since staging it is what takes them away.
  useEffect(() => {
    if (!editor || !visible) return;
    let cancelled = false;
    void gitBaseText(path)
      .then((base) => {
        if (!cancelled) showChangesFrom(editor, base);
      })
      .catch(() => {
        // Marks are an extra. A file with none is only a file with none.
      });
    return () => {
      cancelled = true;
    };
  }, [path, refreshToken, savedAt, editor, visible]);

  /* ---------- jumping to a search result ---------- */

  /** The `nonce` already acted on, so a save cannot re-trigger an old jump. */
  const revealedRef = useRef(0);
  /**
   * The jump made since this tab last came into view. A tab coming into view
   * jumps on the text it had and re-reads the file only after that, so when the
   * read brings new text the jump has to be made again, on the new text.
   */
  const jumpedRef = useRef<MatchTarget | null>(null);
  /** That jump, once the re-read has asked for it. */
  const repeatRef = useRef<MatchTarget | null>(null);

  useEffect(() => {
    if (saved === null || !editor) return;
    const fresh = reveal && revealedRef.current !== reveal.nonce ? reveal : null;
    const target = fresh ?? repeatRef.current;
    if (target === null) return;
    // A match is a place in the source; the effect runs again once it shows.
    if (previewing) {
      setPreviewOn(false);
      return;
    }
    repeatRef.current = null;
    if (fresh) {
      revealedRef.current = fresh.nonce;
      jumpedRef.current = fresh;
      onRevealed?.(fresh.nonce);
    }
    // The buffer, not what is on disk: this is where the caret is going, and a
    // draft is what the reader is looking at. The sweep read the disk, so
    // `locateMatch` re-finds the text when the two have drifted apart.
    const span = locateMatch(editor.state.doc.toString(), target);
    editor.dispatch({
      selection: { anchor: span.start, head: span.end },
      effects: EditorView.scrollIntoView(span.start, { y: "center" }),
    });
    editor.focus();
  }, [reveal, saved, previewing, onRevealed, editor]);

  /* ---------- keys that reach the file from outside the text ---------- */

  useEffect(() => {
    if (!front) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Ctrl+S from anywhere in the window, so it works with the focus parked
      // on the toolbar or the tree.
      if (matchChord(CHORD.save, event)) {
        event.preventDefault();
        void latest.current.save(false);
        return;
      }
      if (!matchChord(CHORD.find, event) || event.defaultPrevented) return;
      // Ctrl+F while this file is in front. Not from another text field: the
      // chat composer or a terminal beside the editor has its own use for the
      // keys, and whoever is typing there did not mean this file.
      const active = document.activeElement;
      const inside = active !== null && rootRef.current?.contains(active) === true;
      if (!inside && active instanceof HTMLElement && isTextField(active)) return;
      event.preventDefault();
      setPreviewOn(false);
      // After the source is back on screen, which a hidden editor cannot focus.
      requestAnimationFrame(() => viewRef.current && openFind(viewRef.current));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [front]);

  // Reload when the tab comes into view, when the window regains focus and on a
  // timer while it is on screen, and only when nothing local would be lost:
  // claude edits these files, and a stale buffer that only says so at save time
  // is worse than one that quietly caught up.
  useEffect(() => {
    if (!visible || dirty) {
      jumpedRef.current = null;
      return;
    }
    const signal = { cancelled: false };
    const reread = (shown: boolean) => {
      const known = savedRef.current;
      // Before the first read has landed, that one is as fresh as this would be.
      if (known === null) return;
      void readTextFileSince(path, known.modifiedMs)
        .then((file) => {
          if (signal.cancelled || pathRef.current !== path) return;
          const jumped = shown ? jumpedRef.current : null;
          if (shown) jumpedRef.current = null;
          // Asked here, not only in the effect's guard: the read is a round
          // trip, and a keystroke landing inside it must not have its edit
          // replaced by what was on disk before it.
          if (!file || !shouldReplace(savedRef.current, dirtyRef.current, file.modifiedMs)) return;
          repeatRef.current = jumped;
          adopt(file);
        })
        .catch(() => {});
    };
    const onFocus = () => reread(false);
    // A tab in the background heard none of the focus events it missed.
    reread(true);
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(onFocus, FOLLOW_POLL_MS);
    return () => {
      signal.cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [adopt, dirty, path, visible]);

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
  }, [front, path, reportFacts, saved, editor]);

  /* ---------- menus ---------- */

  const busy = note.kind === "saving" || note.kind === "formatting";
  const fileMenu = useCallback(
    (): MenuEntry[] => [
      {
        label: "Save",
        accelerator: CHORD.save,
        disabled: !dirty || note.kind === "saving",
        run: () => void save(false),
      },
      {
        label: dirty ? "Revert to Disk" : "Reload from Disk",
        danger: dirty,
        disabled: note.kind === "saving",
        run: () => void load(),
      },
      {
        label: "Format Document",
        accelerator: CHORD.format,
        disabled: busy || lossy,
        run: () => void format(),
      },
      "separator",
      { label: "Show Blame", checked: blameOn, run: () => setBlameShown(!blameOn) },
      {
        label: "Word Wrap",
        accelerator: CHORD.wordWrap,
        checked: wrap,
        run: () => setWordWrap(!wrap),
      },
      previewKind !== null && { label: "Show Preview", checked: previewing, run: togglePreview },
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
    [dirty, note.kind, busy, lossy, save, format, load, path, blameOn, wrap, previewKind, previewing, togglePreview],
  );

  // A file the text reader refused is not an error to print — it is a different
  // pane. Everything else it refuses (too large, not a regular file) has no
  // better view to fall back to and stays a note.
  if (error === BINARY_MARKER) return <BinaryView path={path} />;
  if (error !== null) return <div className="empty-note">{error}</div>;
  if (saved === null) return <div className="editor-loading" aria-busy="true" />;

  let banner: ReactNode = null;
  if (note.kind === "stale")
    // The one state the editor cannot resolve on its own.
    banner = (
      <div className="editor-banner" data-tone="warn">
        <span>Changed on disk since it was opened, probably by claude.</span>
        <button className="button" onClick={() => void load()}>
          Discard mine, reload
        </button>
        <button className="button" onClick={() => void save(true)}>
          Overwrite anyway
        </button>
      </div>
    );
  else if (lossy)
    banner = (
      <div className="editor-banner">
        Not UTF-8 text: shown with � where its bytes could not be decoded, and read-only so a save
        cannot make that permanent.
      </div>
    );
  else if (saved.mixed)
    // Said while the file can still be left alone: a save has one line ending
    // to write, and lines nobody touched would show up in the diff.
    banner = (
      <div className="editor-banner">
        Mixed line endings: saving an edit writes every line as {saved.eol}.
      </div>
    );

  return (
    <div
      className="editor"
      ref={rootRef}
      onContextMenu={(event) =>
        menu.openContextMenu(event, ["editing", "separator", ...fileMenu()])
      }
    >
      <FileBar
        path={path}
        root={root}
        dirty={dirty}
        note={note}
        blameError={blameError}
        blameOn={blameOn}
        onBlame={() => setBlameShown(!blameOn)}
        previewing={previewKind === null ? null : previewing}
        onPreview={togglePreview}
        busy={busy}
        onSave={() => void save(false)}
        onFormat={() => void format()}
        menu={fileMenu}
      />
      {banner}
      {previewing && (
        <div className="editor-preview selectable">
          {previewKind === "markdown" ? (
            <Markdown onOpenFile={onOpenFile} baseDir={parentDir(path) || "/"}>
              {text()}
            </Markdown>
          ) : (
            <img
              className="editor-preview-image"
              alt={baseName(path)}
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text())}`}
            />
          )}
        </div>
      )}
      {/* Kept mounted under the preview: the draft, its undo stack and the caret
          all live in the editor. */}
      <div
        className="editor-host"
        ref={hostRef}
        style={previewing ? { display: "none" } : undefined}
      />
    </div>
  );
});

export default FileView;
