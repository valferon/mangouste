/**
 * The faint vertical lines that mark each level of indentation.
 *
 * Drawn as one backdrop per line rather than as elements in it: a widget per
 * level would put nodes inside the text the caret walks through, and there are
 * a few hundred levels on one screen.
 */

import { getIndentUnit } from "@codemirror/language";
import { RangeSetBuilder, type EditorState, type Text } from "@codemirror/state";
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";

/** Columns of leading whitespace, or null for a line holding nothing else. */
export function indentColumns(line: string, tabSize: number): number | null {
  let columns = 0;
  for (const char of line) {
    if (char === " ") columns += 1;
    else if (char === "\t") columns += tabSize - (columns % tabSize);
    else return columns;
  }
  return null;
}

/** How far to look for a line with something on it, from a blank one. */
const BLANK_REACH = 60;

/**
 * Guides for one line.
 *
 * A blank line takes the shallower of its neighbours, so a guide runs through a
 * gap in a block but stops with the block instead of hanging into the gap after
 * it.
 */
export function guidesFor(doc: Text, number: number, unit: number, tabSize: number): number {
  const own = indentColumns(doc.line(number).text, tabSize);
  const levels = (columns: number) => Math.ceil(columns / unit);
  if (own !== null) return levels(own);
  const reach = (step: 1 | -1): number => {
    for (let i = 1; i <= BLANK_REACH; i += 1) {
      const at = number + step * i;
      if (at < 1 || at > doc.lines) return 0;
      const columns = indentColumns(doc.line(at).text, tabSize);
      if (columns !== null) return columns;
    }
    return 0;
  };
  return levels(Math.min(reach(-1), reach(1)));
}

const guides = new Map<string, Decoration>();
function guideDecoration(levels: number, unit: number): Decoration {
  const key = `${levels}:${unit}`;
  const known = guides.get(key);
  if (known) return known;
  const made = Decoration.line({
    attributes: { style: `--guides:${levels};--guide-unit:${unit}ch` },
    class: "cm-guides",
  });
  guides.set(key, made);
  return made;
}

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const unit = getIndentUnit(state as EditorState);
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let at = from; at <= to; ) {
      const line = state.doc.lineAt(at);
      const levels = guidesFor(state.doc, line.number, unit, state.tabSize);
      if (levels > 0) builder.add(line.from, line.from, guideDecoration(levels, unit));
      at = line.to + 1;
    }
  }
  return builder.finish();
}

export const indentGuides = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      const { startState, state } = update;
      const resized = getIndentUnit(startState) !== getIndentUnit(state) || startState.tabSize !== state.tabSize;
      if (update.docChanged || update.viewportChanged || resized) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
