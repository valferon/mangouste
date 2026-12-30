/**
 * The editor, assembled: what every file gets, whatever it holds.
 *
 * Kept apart from the pane that shows it. This knows about text, keys and
 * drawing; `panes/FileView.tsx` knows about files, saving and the other writer.
 */

import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  insertBlankLine,
  insertTab,
  isolateHistory,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  selectLine,
  toggleBlockComment,
  toggleComment,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldAll,
  foldCode,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  unfoldAll,
  unfoldCode,
} from "@codemirror/language";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  highlightSelectionMatches,
  selectNextOccurrence,
  selectSelectionMatches,
} from "@codemirror/search";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type Command,
  type KeyBinding,
} from "@codemirror/view";
import type { Indent } from "../lib/editorFacts";
import { textEdits } from "../lib/externalEdit";
import type { RichField } from "../lib/richField";
import { changeMarks, closePeek, nextChange, previousChange } from "./changeMarks";
import { findPanel, openFind, openReplace } from "./findPanel";
import { indentGuides } from "./indentGuides";
import { editorTheme } from "./theme";
import { wordHighlights } from "./wordMatches";
import { wrapIndent } from "./wrapIndent";

/** The parts of an open editor that are swapped rather than set once. */
export const slots = {
  language: new Compartment(),
  indent: new Compartment(),
  readOnly: new Compartment(),
  wrap: new Compartment(),
  blame: new Compartment(),
  suggest: new Compartment(),
};

/** A new line above, at this one's indentation. Below is CodeMirror's own. */
const insertLineAbove: Command = (view) => {
  if (view.state.readOnly) return false;
  view.dispatch(
    view.state.changeByRange((range) => {
      const line = view.state.doc.lineAt(range.head);
      const indent = /^\s*/.exec(line.text)?.[0] ?? "";
      return {
        changes: { from: line.from, insert: `${indent}\n` },
        range: EditorSelection.cursor(line.from + indent.length),
      };
    }),
    { scrollIntoView: true, userEvent: "input" },
  );
  return true;
};

/** Tab: over a selection it indents, at a caret it types up to the next stop. */
const tabKey: Command = (view) => {
  const { state } = view;
  // First, because not every command below asks: `insertTab` types into a file
  // that can only be read, and leaves it dirty with no way to save it.
  if (state.readOnly) return false;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore(view);
  const unit = state.facet(indentUnit);
  if (unit === "\t") return insertTab(view);
  view.dispatch(
    state.changeByRange((range) => {
      const line = state.doc.lineAt(range.head);
      const insert = " ".repeat(unit.length - ((range.head - line.from) % unit.length));
      return {
        changes: { from: range.head, insert },
        range: EditorSelection.cursor(range.head + insert.length),
      };
    }),
    { scrollIntoView: true, userEvent: "input" },
  );
  return true;
};

/**
 * VS Code's bindings, where CodeMirror's differ or have none.
 *
 * The window's own chords are not here and need no exceptions: `App` listens in
 * the capture phase, so `Ctrl+P` or `Ctrl+Shift+K` never reaches this table.
 */
const codeKeys: KeyBinding[] = [
  { key: "Mod-f", run: openFind, scope: "editor search-panel" },
  { key: "Mod-h", mac: "Cmd-Alt-f", run: openReplace, scope: "editor search-panel", preventDefault: true },
  { key: "F3", run: findNext, shift: findPrevious, scope: "editor search-panel", preventDefault: true },
  { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
  { key: "Mod-Shift-l", run: selectSelectionMatches },
  { key: "Mod-l", run: selectLine, preventDefault: true },
  { key: "Mod-/", run: toggleComment },
  { key: "Shift-Alt-a", run: toggleBlockComment },
  { key: "Alt-ArrowUp", run: moveLineUp, shift: copyLineUp },
  { key: "Alt-ArrowDown", run: moveLineDown, shift: copyLineDown },
  { key: "Ctrl-Alt-ArrowUp", mac: "Cmd-Alt-ArrowUp", run: addCursorAbove },
  { key: "Ctrl-Alt-ArrowDown", mac: "Cmd-Alt-ArrowDown", run: addCursorBelow },
  { key: "Mod-Enter", run: insertBlankLine },
  { key: "Mod-Shift-Enter", run: insertLineAbove },
  { key: "Mod-]", run: indentMore },
  { key: "Mod-[", run: indentLess },
  { key: "Mod-Shift-[", run: foldCode },
  { key: "Mod-Shift-]", run: unfoldCode },
  { key: "Mod-k Mod-0", run: foldAll },
  { key: "Mod-k Mod-j", run: unfoldAll },
  { key: "Mod-k Mod-k", run: deleteLine },
  { key: "Mod-Shift-\\", run: cursorMatchingBracket },
  { key: "Alt-F3", run: nextChange, shift: previousChange },
  { key: "Escape", run: closePeek },
  // From the text as well as from the box, which has a key of its own for it.
  { key: "Escape", run: closeSearchPanel },
  { key: "Tab", run: acceptCompletion },
  { key: "Tab", run: tabKey, shift: indentLess },
];

const indentText = (indent: Indent): string =>
  indent.kind === "tabs" ? "\t" : " ".repeat(indent.size);

export const indentExtension = (indent: Indent): Extension => [
  indentUnit.of(indentText(indent)),
  EditorState.tabSize.of(indent.size),
];

export const readOnlyExtension = (on: boolean): Extension => [
  EditorState.readOnly.of(on),
  EditorView.editable.of(!on),
  // Not editable is not focusable, and a file you can only read still wants its
  // arrow keys and Ctrl+F.
  on ? EditorView.contentAttributes.of({ tabindex: "0" }) : [],
];

export const wrapExtension = (on: boolean): Extension => (on ? [EditorView.lineWrapping, wrapIndent] : []);

export const suggestExtension = (whileTyping: boolean): Extension =>
  autocompletion({
    activateOnTyping: whileTyping,
    maxRenderedOptions: 60,
    icons: false,
    // Words already in the file, for the many languages whose grammar brings no
    // completions of its own.
    ...(whileTyping ? {} : { override: [completeAnyWord] }),
  });

const words = EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]);

export interface EditorOptions {
  indent: Indent;
  readOnly: boolean;
  wrap: boolean;
  suggest: boolean;
  /** Everything the pane adds: listeners, the blame column. */
  extra: Extension;
}

export function editorExtensions(options: EditorOptions): Extension {
  return [
    slots.blame.of([]),
    lineNumbers(),
    changeMarks,
    foldGutter({
      markerDOM(open) {
        const marker = document.createElement("span");
        marker.className = "cm-fold-marker";
        marker.dataset.open = String(open);
        marker.textContent = "›";
        marker.title = open ? "Fold" : "Unfold";
        return marker;
      },
    }),
    codeFolding({ placeholderText: "⋯" }),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection({ cursorBlinkRate: 1060 }),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches({ minSelectionLength: 2 }),
    wordHighlights,
    indentGuides,
    findPanel,
    words,
    editorTheme,
    slots.language.of([]),
    slots.indent.of(indentExtension(options.indent)),
    slots.readOnly.of(readOnlyExtension(options.readOnly)),
    slots.wrap.of(wrapExtension(options.wrap)),
    slots.suggest.of(suggestExtension(options.suggest)),
    Prec.high(keymap.of(codeKeys)),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...foldKeymap,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    options.extra,
  ];
}

/**
 * Bring the editor to `text` by editing only what differs.
 *
 * `undoable` for a formatter, which you may want back. Not for a re-read from
 * disk: undoing what claude wrote to the file would leave a dirty buffer that
 * nobody typed, one Ctrl+S from reverting its work.
 */
export function applyText(view: EditorView, text: string, undoable: boolean): void {
  const changes = textEdits(view.state.doc.toString(), text);
  if (changes.length === 0) return;
  const { scrollTop, scrollLeft } = view.scrollDOM;
  view.dispatch({
    changes,
    annotations: undoable
      ? [isolateHistory.of("full"), Transaction.userEvent.of("input.format")]
      : [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
  });
  view.scrollDOM.scrollTop = scrollTop;
  view.scrollDOM.scrollLeft = scrollLeft;
}

/** The editor, as the menus and the X11 selection bridge see it. */
export function richFieldOf(view: EditorView): RichField {
  const selection = () => {
    const { state } = view;
    return state.selection.ranges
      .filter((range) => !range.empty)
      .map((range) => state.sliceDoc(range.from, range.to))
      .join(state.lineBreak);
  };
  return {
    get readOnly() {
      return view.state.readOnly;
    },
    focus: () => view.focus(),
    selection,
    insert(text) {
      view.dispatch(view.state.replaceSelection(text), {
        scrollIntoView: true,
        userEvent: "input.paste",
      });
    },
    insertAt(x, y, text) {
      const at = view.posAtCoords({ x, y }, false);
      view.dispatch({
        changes: { from: at, insert: text },
        selection: { anchor: at + view.state.toText(text).length },
        userEvent: "input.paste",
      });
      view.focus();
    },
    deleteSelection() {
      view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" });
    },
    selectAll: () => void selectAll(view),
    undo: () => void undo(view),
    redo: () => void redo(view),
    remember() {
      const { state } = view;
      return () => {
        // Only a highlight that was dropped is put back. One that moved, or a
        // buffer that changed under it, is the user having gone on.
        const now = view.state;
        if (now.doc !== state.doc || !view.hasFocus) return;
        if (now.selection.eq(state.selection)) return;
        if (now.selection.ranges.some((range) => !range.empty)) return;
        view.dispatch({ selection: state.selection });
      };
    },
  };
}
