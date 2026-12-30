/**
 * What this file changes, marked beside its lines: added, edited, removed.
 *
 * Compared with the index as you type, so a mark appears on the keystroke that
 * makes it and goes with the one that undoes it. In a window whose other half
 * is claude editing the same tree, this is the quickest answer to "what did it
 * just do to this file".
 */

import { StateEffect, StateField, Text, type EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  GutterMarker,
  WidgetType,
  gutter,
  type Command,
  type DecorationSet,
} from "@codemirror/view";
import type { LineChange } from "../lib/lineDiff";
import { changesBetween, replaceLines, updateChanges } from "./lineChanges";
import { visibleWidth } from "./visibleWidth";

interface Changes {
  /** The text compared against. Null while there is none, and nothing is marked. */
  base: Text | null;
  /** Lines of `base` against lines of the document, counted from 0. */
  chunks: readonly LineChange[];
  /** Index of the change whose old text is open under it. */
  open: number | null;
}

const NONE: Changes = { base: null, chunks: [], open: null };

const setBase = StateEffect.define<Text | null>();
const setOpen = StateEffect.define<number | null>();

const changesField = StateField.define<Changes>({
  create: () => NONE,
  update(value, transaction) {
    let next = value;
    // The edit before the effects that came with it. A revert closes the peek in
    // the same transaction, and skipping the edit then left every change below
    // it at its old place, for the next revert to write over the wrong lines.
    if (transaction.docChanged && value.base) {
      const { startState, newDoc, changes } = transaction;
      const chunks = updateChanges(value.chunks, value.base, startState.doc, newDoc, changes);
      next = { ...value, chunks, open: chunks.length === value.chunks.length ? value.open : null };
    }
    for (const effect of transaction.effects) {
      if (effect.is(setBase)) {
        const base = effect.value;
        next = { base, chunks: base ? changesBetween(base, transaction.newDoc) : [], open: null };
      }
      if (effect.is(setOpen)) next = { ...next, open: effect.value };
    }
    return next;
  },
});

export type ChangeKind = "added" | "edited" | "removed";

/** An insertion has nothing on the old side, a removal nothing on the new one. */
export function kindOf(chunk: LineChange): ChangeKind {
  if (chunk.fromA === chunk.toA) return "added";
  return chunk.fromB === chunk.toB ? "removed" : "edited";
}

/**
 * The line a change is drawn on when it has none of its own: the one that closed
 * over the removal, or the last when it was the end that went.
 */
const markedFrom = (chunk: LineChange, lines: number): number => Math.min(chunk.fromB, lines - 1);

/** Index of the change marked on line `line` (from 0) of a document `lines` long, or -1. */
export function chunkAt(chunks: readonly LineChange[], line: number, lines: number): number {
  let low = 0;
  let high = chunks.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const chunk = chunks[mid];
    const from = markedFrom(chunk, lines);
    if (Math.max(from, chunk.toB - 1) < line) low = mid + 1;
    else if (from > line) high = mid - 1;
    else return mid;
  }
  return -1;
}

const chunkAtPos = (state: EditorState, pos: number): number =>
  chunkAt(state.field(changesField).chunks, state.doc.lineAt(pos).number - 1, state.doc.lines);

const TITLE: Record<ChangeKind, string> = {
  added: "Added since the last stage. Click to see it.",
  edited: "Changed since the last stage. Click to see what it was.",
  removed: "Lines removed here. Click to see them.",
};

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: ChangeKind) {
    super();
  }
  override eq(other: ChangeMarker) {
    return other.kind === this.kind;
  }
  override toDOM() {
    const mark = document.createElement("div");
    mark.className = "cm-change";
    mark.dataset.kind = this.kind;
    mark.title = TITLE[this.kind];
    return mark;
  }
}

const MARKERS: Record<ChangeKind, ChangeMarker> = {
  added: new ChangeMarker("added"),
  edited: new ChangeMarker("edited"),
  removed: new ChangeMarker("removed"),
};

const changeGutter = gutter({
  class: "cm-change-gutter",
  lineMarker(view, line) {
    const at = chunkAtPos(view.state, line.from);
    return at < 0 ? null : MARKERS[kindOf(view.state.field(changesField).chunks[at])];
  },
  lineMarkerChange: (update) =>
    update.startState.field(changesField).chunks !== update.state.field(changesField).chunks,
  domEventHandlers: {
    mousedown(view, line, event) {
      const { open } = view.state.field(changesField);
      const at = chunkAtPos(view.state, line.from);
      if (at < 0) return false;
      event.preventDefault();
      view.dispatch({ effects: setOpen.of(open === at ? null : at) });
      return true;
    },
  },
});

/** Longest removed run drawn in the peek. It is a reminder, not a second editor. */
const PEEK_LINES = 40;

const button = (label: string, title: string, run: () => void): HTMLButtonElement => {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "toggle-button";
  element.textContent = label;
  element.title = title;
  element.addEventListener("mousedown", (event) => event.preventDefault());
  element.addEventListener("click", run);
  return element;
};

/** The old text of one change, under it, with the way to put it back. */
class PeekWidget extends WidgetType {
  constructor(
    readonly index: number,
    readonly count: number,
    readonly removed: string | null,
    readonly readOnly: boolean,
  ) {
    super();
  }
  override eq(other: PeekWidget) {
    return (
      other.index === this.index &&
      other.count === this.count &&
      other.removed === this.removed &&
      other.readOnly === this.readOnly
    );
  }
  override toDOM(view: EditorView) {
    const root = document.createElement("div");
    root.className = "cm-change-peek";
    const head = document.createElement("div");
    head.className = "cm-change-peek-head";
    const title = document.createElement("span");
    title.textContent = `Change ${this.index + 1} of ${this.count}`;
    const actions = document.createElement("span");
    actions.className = "cm-change-peek-actions";
    actions.append(
      button("↑", "Previous change (Shift+Alt+F3)", () => previousChange(view)),
      button("↓", "Next change (Alt+F3)", () => nextChange(view)),
    );
    if (!this.readOnly) {
      actions.append(
        button("Revert", "Put these lines back the way they were", () => revertOpen(view)),
      );
    }
    actions.append(button("×", "Close (Escape)", () => closePeek(view)));
    head.append(title, actions);
    root.append(head);

    const body = document.createElement("div");
    body.className = "cm-change-peek-body selectable";
    if (this.removed === null) {
      body.dataset.empty = "true";
      body.textContent = "New lines: nothing was here before.";
    } else {
      const lines = this.removed.split("\n");
      const shown = lines.slice(0, PEEK_LINES);
      const hidden = lines.length - shown.length;
      body.textContent = shown.join("\n") + (hidden > 0 ? `\n… ${hidden} more lines` : "");
    }
    root.append(body);
    return root;
  }
  override ignoreEvent() {
    return true;
  }
}

/** The lines a change took the place of, or null when it is only new ones. */
function oldText(base: Text, chunk: LineChange): string | null {
  if (chunk.fromA === chunk.toA) return null;
  return base.sliceString(base.line(chunk.fromA + 1).from, base.line(chunk.toA).to);
}

const addedLine = Decoration.line({ class: "cm-change-line" });

function peek(state: EditorState): DecorationSet {
  const changes = state.field(changesField);
  if (changes.open === null || !changes.base) return Decoration.none;
  const chunk = changes.chunks[changes.open];
  if (!chunk) return Decoration.none;
  const { doc } = state;
  const widget = Decoration.widget({
    widget: new PeekWidget(
      changes.open,
      changes.chunks.length,
      oldText(changes.base, chunk),
      state.readOnly,
    ),
    block: true,
    side: 1,
  });
  const ranges = [];
  for (let number = chunk.fromB + 1; number <= chunk.toB; number += 1) {
    ranges.push(addedLine.range(doc.line(number).from));
  }
  const under = doc.line(Math.max(markedFrom(chunk, doc.lines) + 1, chunk.toB));
  return Decoration.set([...ranges, widget.range(under.to)], true);
}

function openChange(view: EditorView, index: number): boolean {
  const { chunks } = view.state.field(changesField);
  const chunk = chunks[index];
  if (!chunk) return false;
  const { doc } = view.state;
  const at = doc.line(markedFrom(chunk, doc.lines) + 1).from;
  view.dispatch({
    selection: { anchor: at },
    effects: [setOpen.of(index), EditorView.scrollIntoView(at, { y: "center" })],
  });
  return true;
}

/** From the open change if there is one, else from the caret. Wraps. */
function step(view: EditorView, delta: 1 | -1): boolean {
  const { chunks, open } = view.state.field(changesField);
  if (chunks.length === 0) return false;
  if (open !== null) return openChange(view, (open + delta + chunks.length) % chunks.length);
  const { doc, selection } = view.state;
  const caret = doc.lineAt(selection.main.head).number - 1;
  const after = chunks.findIndex((chunk) => markedFrom(chunk, doc.lines) >= caret);
  if (delta === 1) return openChange(view, after < 0 ? 0 : after);
  // The one before the first that is past the caret; with none past it, the last.
  return openChange(view, after <= 0 ? chunks.length - 1 : after - 1);
}

export const nextChange: Command = (view) => step(view, 1);
export const previousChange: Command = (view) => step(view, -1);

export const closePeek: Command = (view) => {
  if (view.state.field(changesField, false)?.open == null) return false;
  view.dispatch({ effects: setOpen.of(null) });
  view.focus();
  return true;
};

/** Put the open change back to the staged text. An edit like any other: undoable. */
export function revertOpen(view: EditorView): boolean {
  const { base, chunks, open } = view.state.field(changesField);
  const chunk = open === null ? undefined : chunks[open];
  if (!base || !chunk) return false;
  view.dispatch({
    changes: replaceLines(view.state.doc, chunk.fromB, chunk.toB, oldText(base, chunk)),
    effects: setOpen.of(null),
    userEvent: "input.revert",
  });
  view.focus();
  return true;
}

/** Compare against `text` from here on, or against nothing. */
export function showChangesFrom(view: EditorView, text: string | null): void {
  const current = view.state.field(changesField).base;
  const next = text === null ? null : Text.of(text.split(/\r\n?|\n/));
  // Re-read on every save and focus, and nearly always the same: an equal base
  // must not close a peek somebody is reading.
  if (current === next || (current && next && current.eq(next))) return;
  view.dispatch({ effects: setBase.of(next) });
}

export const changeMarks: Extension = [
  changesField,
  changeGutter,
  visibleWidth,
  EditorView.decorations.compute([changesField], peek),
];

/** For tests: the change list a state holds. */
export const changesOf = (state: EditorState): readonly LineChange[] =>
  state.field(changesField).chunks;
