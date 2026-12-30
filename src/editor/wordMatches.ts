/**
 * Where else on screen the name under the caret is.
 *
 * CodeMirror's own does this for any word, keywords included. Every file opens
 * with the caret on its first one, so opening a module boxed each `import` in
 * it before anything had been asked.
 */

import { syntaxTree } from "@codemirror/language";
import { SearchCursor } from "@codemirror/search";
import { CharCategory, type EditorState } from "@codemirror/state";
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";

interface Span {
  from: number;
  to: number;
}

export interface CaretWord extends Span {
  text: string;
}

/** Shorter ones are loop counters, and in everything. */
const MIN_LENGTH = 2;
/** More than this on one screen is a pattern in the text and not a name in it. */
const MAX_MATCHES = 100;

/** The name the caret is on, or null when it is on none. */
export function wordAtCaret(state: EditorState): CaretWord | null {
  const { ranges, main } = state.selection;
  if (ranges.length > 1 || !main.empty) return null;
  const word = state.wordAt(main.head);
  if (!word || word.to - word.from < MIN_LENGTH) return null;
  const text = state.sliceDoc(word.from, word.to);
  // A grammar names a keyword's node after the keyword. The older, line by line
  // ones have a node called that instead.
  const { name } = syntaxTree(state).resolveInner(word.from, 1);
  return name === text || name === "keyword" ? null : { from: word.from, to: word.to, text };
}

/** The word's places in `ranges`, itself included. Empty when there are too many. */
export function wordMatches(state: EditorState, word: CaretWord, ranges: readonly Span[]): Span[] {
  const category = state.charCategorizer(word.from);
  const isEdge = (from: number, to: number) => category(state.sliceDoc(from, to)) !== CharCategory.Word;
  const found: Span[] = [];
  for (const { from, to } of ranges) {
    const cursor = new SearchCursor(state.doc, word.text, from, to);
    for (let step = cursor.next(); !step.done; step = cursor.next()) {
      const match = step.value;
      if (!isEdge(match.from - 1, match.from) || !isEdge(match.to, match.to + 1)) continue;
      if (found.length === MAX_MATCHES) return [];
      found.push({ from: match.from, to: match.to });
    }
  }
  return found;
}

const own = Decoration.mark({ class: "cm-selectionMatch cm-selectionMatch-main" });
const other = Decoration.mark({ class: "cm-selectionMatch" });

function marks(view: EditorView): DecorationSet {
  const word = wordAtCaret(view.state);
  if (word === null) return Decoration.none;
  return Decoration.set(
    wordMatches(view.state, word, view.visibleRanges).map(({ from, to }) =>
      (from === word.from ? own : other).range(from, to),
    ),
  );
}

export const wordHighlights = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = marks(view);
    }
    update(update: ViewUpdate) {
      const parsed = syntaxTree(update.startState) !== syntaxTree(update.state);
      if (update.docChanged || update.selectionSet || update.viewportChanged || parsed) {
        this.decorations = marks(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
