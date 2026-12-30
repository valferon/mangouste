/**
 * Wrapped lines carry on at their own indent instead of at the edge.
 *
 * A wrapped line that goes back to column 0 breaks the one thing indentation is
 * for: the eye finds a block by its left side, and every long line puts a hole
 * in it. Padding moves the whole line in and an equal negative `text-indent`
 * moves its first row back, so only the rows after it hang. Nothing in the text
 * changes, and CodeMirror allows for `text-indent` when it draws a selection.
 */

import { RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { indentColumns } from "./indentGuides";

/** Past this the hanging rows would be a ribbon of two words each. */
const MAX_HANG = 40;

/** Columns the rows after the first are moved in by. */
export function hangFor(line: string, tabSize: number): number {
  return Math.min(indentColumns(line, tabSize) ?? 0, MAX_HANG);
}

const hangs = Array.from({ length: MAX_HANG + 1 }, (_, columns) =>
  Decoration.line({ class: "cm-hang", attributes: { style: `--hang:${columns}ch` } }),
);

function build({ state, visibleRanges }: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of visibleRanges) {
    for (let at = from; at <= to; ) {
      const line = state.doc.lineAt(at);
      const hang = hangFor(line.text, state.tabSize);
      if (hang > 0) builder.add(line.from, line.from, hangs[hang]);
      at = line.to + 1;
    }
  }
  return builder.finish();
}

export const wrapIndent: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      const { startState, state } = update;
      if (update.docChanged || update.viewportChanged || startState.tabSize !== state.tabSize) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
