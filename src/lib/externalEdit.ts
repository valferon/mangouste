/**
 * Turning "the file is now this text" into the edits that get it there.
 *
 * Two things replace a whole buffer: a re-read after claude wrote the file, and
 * a formatter. Doing it literally throws away the caret, the scroll position,
 * the folds and the marks in the gutter, all of which hang off positions in the
 * text. As a list of edits, whatever sits outside them stays put.
 */

import { diff } from "@codemirror/merge";
import { lineDiff } from "./lineDiff";

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * Within lines that differ, how hard to look for what in them does. That keeps
 * the caret on its word through a reindent, and is not worth a wait: past this
 * the lines are replaced whole.
 */
const DIFF_CONFIG = { scanLimit: 500, timeout: 20 };
const FINE_MAX = 4_000;
/** The same for all of them together: a formatter can touch every line there is. */
const FINE_BUDGET_MS = 80;

/** Where each line starts, and where one after the last would. */
function lineStarts(lines: readonly string[]): number[] {
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length + 1);
  return starts;
}

/**
 * `edit`, made on a text of `length` with one more line break after it, as an
 * edit of the text itself.
 */
function withoutLastBreak({ from, to, insert }: TextEdit, length: number): TextEdit {
  if (to <= length) return { from, to, insert };
  // Both texts had the break added, so what is written over it ends in one.
  if (from > length) return { from: length, to: length, insert: `\n${insert.slice(0, -1)}` };
  if (insert !== "") return { from, to: length, insert: insert.slice(0, -1) };
  // The last lines went, and the break before them is the one that goes too.
  return { from: from - 1, to: length, insert };
}

/** Edits taking `before` to `after`, in order and not overlapping. */
export function textEdits(before: string, after: string): TextEdit[] {
  if (before === after) return [];
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const oldStarts = lineStarts(oldLines);
  const newStarts = lineStarts(newLines);
  // Every line with its break, the last one included, so that no line is a
  // special case until the very end: see `withoutLastBreak`.
  const oldText = `${before}\n`;
  const newText = `${after}\n`;
  const until = performance.now() + FINE_BUDGET_MS;
  return lineDiff(oldLines, newLines)
    .flatMap((change) => {
      const from = oldStarts[change.fromA];
      const was = oldText.slice(from, oldStarts[change.toA]);
      const now = newText.slice(newStarts[change.fromB], newStarts[change.toB]);
      if (was.length + now.length > FINE_MAX || performance.now() > until) {
        return [{ from, to: from + was.length, insert: now }];
      }
      return diff(was, now, DIFF_CONFIG).map((part) => ({
        from: from + part.fromA,
        to: from + part.toA,
        insert: now.slice(part.fromB, part.toB),
      }));
    })
    .map((edit) => withoutLastBreak(edit, before.length));
}
