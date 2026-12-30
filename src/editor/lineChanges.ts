/**
 * A document against the text it is compared with, line by line, kept up to
 * date as it is typed in.
 *
 * In line numbers and not offsets: an offset one past a last line that has no
 * line break is a place that does not exist, and the two texts seldom agree on
 * who ends with one.
 */

import type { ChangeDesc, ChangeSpec, Text } from "@codemirror/state";
import { lineDiff, type LineChange } from "../lib/lineDiff";

/** Lines looked at around an edit, so that it can join up with what is near it. */
const MARGIN = 3;

/** Lines `[from, to)` of `text`, counted from 0. */
const slice = (text: Text, from: number, to: number): string[] =>
  from >= to ? [] : [...text.iterLines(from + 1, to + 1)];

/** What differs between lines `[fromA, toA)` of `base` and `[fromB, toB)` of `doc`. */
function changesIn(base: Text, fromA: number, toA: number, doc: Text, fromB: number, toB: number): LineChange[] {
  return lineDiff(slice(base, fromA, toA), slice(doc, fromB, toB)).map((change) => ({
    fromA: change.fromA + fromA,
    toA: change.toA + fromA,
    fromB: change.fromB + fromB,
    toB: change.toB + fromB,
  }));
}

export const changesBetween = (base: Text, doc: Text): LineChange[] =>
  changesIn(base, 0, base.lines, doc, 0, doc.lines);

/** The lines of `before` an edit touched, as `[from, to)`. */
function touchedLines(before: Text, edit: ChangeDesc): [number, number] {
  let from = before.length;
  let to = 0;
  edit.iterChangedRanges((fromOld, toOld) => {
    from = Math.min(from, fromOld);
    to = Math.max(to, toOld);
  });
  return [before.lineAt(from).number - 1, before.lineAt(Math.max(from, to)).number];
}

/**
 * `changes` after `edit` took `before` to `after`, looking again only around it.
 *
 * Comparing the whole file on every key would be most of what a key costs in a
 * long one. Several edits at once are taken as one from the first to the last.
 */
export function updateChanges(
  changes: readonly LineChange[],
  base: Text,
  before: Text,
  after: Text,
  edit: ChangeDesc,
): LineChange[] {
  const [first, last] = touchedLines(before, edit);
  const near = { from: Math.max(0, first - MARGIN), to: Math.min(before.lines, last + MARGIN) };
  // A change it reaches into is looked at whole. Both ends are then on lines the
  // two texts share, which is what makes the lines of `base` across from them known.
  const above = changes.filter((change) => change.toB < near.from);
  const below = changes.filter((change) => change.fromB > near.to);
  const inside = changes.slice(above.length, changes.length - below.length);
  const fromB = Math.min(near.from, inside[0]?.fromB ?? near.from);
  const toB = Math.max(near.to, inside.at(-1)?.toB ?? near.to);
  const shiftAbove = above.length === 0 ? 0 : above[above.length - 1].toA - above[above.length - 1].toB;
  const shiftBelow = inside.length === 0 ? shiftAbove : inside[inside.length - 1].toA - inside[inside.length - 1].toB;
  const grown = after.lines - before.lines;
  return [
    ...above,
    ...changesIn(base, fromB + shiftAbove, toB + shiftBelow, after, fromB, toB + grown),
    ...(grown === 0
      ? below
      : below.map((change) => ({ ...change, fromB: change.fromB + grown, toB: change.toB + grown }))),
  ];
}

/** The edit putting `text`, or nothing at all when null, where lines `[from, to)` are. */
export function replaceLines(doc: Text, from: number, to: number, text: string | null): ChangeSpec {
  if (text !== null) {
    if (from < to) return { from: doc.line(from + 1).from, to: doc.line(to).to, insert: text };
    // Between two lines, or after the last: one more line break either way.
    return from < doc.lines
      ? { from: doc.line(from + 1).from, insert: `${text}\n` }
      : { from: doc.length, insert: `\n${text}` };
  }
  if (from >= to) return [];
  // The line break that goes with them is the one after, or before at the end.
  return to < doc.lines
    ? { from: doc.line(from + 1).from, to: doc.line(to + 1).from }
    : { from: Math.max(0, doc.line(from + 1).from - 1), to: doc.length };
}
