/**
 * Who last touched each line, beside the line numbers.
 *
 * The names are pinned to the text rather than to row numbers. `git blame`
 * describes the file on disk, so the column used to slide out of step at the
 * first unsaved line and could only dim itself to say so. Held as positions,
 * a name moves with its line, and a line typed since has no name at all, which
 * is the truth about it.
 */

import {
  ChangeSet,
  MapMode,
  RangeSet,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Extension,
  type Range,
  type Text,
} from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import {
  blameAge,
  blameAuthor,
  blameRows,
  blameTitle,
  isUncommitted,
} from "../lib/blame";
import { textEdits } from "../lib/externalEdit";
import type { Blame, BlameCommit } from "../lib/types";

export interface BlameHandlers {
  onOpen: (commit: BlameCommit) => void;
  onMenu: (event: MouseEvent, commit: BlameCommit) => void;
}

class BlameMarker extends GutterMarker {
  override elementClass: string;
  constructor(
    readonly commit: BlameCommit,
    /** First line of a run by one commit: the only one that is labelled. */
    readonly first: boolean,
  ) {
    super();
    this.elementClass = isUncommitted(commit.sha) ? "cm-blame-line cm-blame-own" : "cm-blame-line";
  }
  override eq(other: BlameMarker) {
    return other.commit === this.commit && other.first === this.first;
  }
  override toDOM() {
    const row = document.createElement("div");
    row.className = "cm-blame-row";
    row.title = blameTitle(this.commit);
    // The blank rows under the first are what make a commit's lines one block.
    if (this.first) {
      const author = document.createElement("span");
      author.className = "blame-author";
      author.textContent = blameAuthor(this.commit);
      const age = document.createElement("span");
      age.className = "blame-age";
      age.textContent = blameAge(this.commit.timestamp);
      row.append(author, age);
    }
    return row;
  }
}

/**
 * `names`, one at the start of each line it is about, after an edit.
 *
 * A position in the text goes one way or the other when something is inserted
 * exactly there, and at the start of a line neither is right: a letter typed
 * there belongs after the name, a whole line above belongs before it. So around
 * the edit a name goes to the start of whatever line its own has become. Where
 * two end up on one line, the line that kept its beginning has it.
 */
export function carryNames<T extends GutterMarker>(
  names: RangeSet<T>,
  before: Text,
  edit: ChangeDesc,
  after: Text,
): RangeSet<T> {
  let from = before.length;
  let to = -1;
  edit.iterChangedRanges((fromOld, toOld) => {
    from = Math.min(from, fromOld);
    to = Math.max(to, toOld);
  });
  if (to < 0) return names;
  const start = before.lineAt(from).from;
  const end = before.lineAt(to).to;
  const near = new Map<number, { name: T; whole: boolean }>();
  names.between(start, end, (at, _, name) => {
    const whole = edit.mapPos(at, 1, MapMode.TrackAfter) !== null;
    const line = after.lineAt(edit.mapPos(at, 1)).from;
    const held = near.get(line);
    if (!held || (whole && !held.whole)) near.set(line, { name, whole });
  });
  return names.map(edit).update({
    filterFrom: edit.mapPos(start, -1),
    filterTo: edit.mapPos(end, 1),
    filter: () => false,
    add: [...near].map(([line, { name }]) => name.range(line)),
    sort: true,
  });
}

const setBlame = StateEffect.define<RangeSet<BlameMarker>>();

const blameField = StateField.define<RangeSet<BlameMarker>>({
  create: () => RangeSet.empty,
  update(markers, transaction) {
    let next = transaction.docChanged
      ? carryNames(markers, transaction.startState.doc, transaction.changes, transaction.newDoc)
      : markers;
    for (const effect of transaction.effects) if (effect.is(setBlame)) next = effect.value;
    return next;
  },
});

/** `blame` as names pinned to the lines of `saved`, the text it was read from. */
function pinned(blame: Blame, saved: Text): RangeSet<BlameMarker> {
  const ranges: Range<BlameMarker>[] = [];
  blameRows(blame).forEach((row, index) => {
    if (index < saved.lines) {
      ranges.push(new BlameMarker(row.commit, row.first).range(saved.line(index + 1).from));
    }
  });
  return RangeSet.of(ranges);
}

/**
 * Put `blame` beside the lines it is about.
 *
 * Those are the lines of `saved`, the file as it is on disk. With edits not
 * saved yet the buffer has others, so the names are carried over the same way
 * they would have been had they been there when it was typed in.
 */
export function showBlame(view: EditorView, blame: Blame, saved: Text): void {
  if (!view.state.field(blameField, false)) return;
  const { doc } = view.state;
  const names = pinned(blame, saved);
  const edits = doc.eq(saved) ? [] : textEdits(saved.toString(), doc.toString());
  const edit = ChangeSet.of(edits, saved.length);
  view.dispatch({ effects: setBlame.of(carryNames(names, saved, edit, doc)) });
}

export function blameGutter(handlers: BlameHandlers): Extension {
  const commitAt = (view: EditorView, from: number): BlameCommit | null => {
    let found: BlameCommit | null = null;
    view.state.field(blameField).between(from, from, (_, __, marker) => {
      found = marker.commit;
      return false;
    });
    return found;
  };
  return [
    blameField,
    gutter({
      class: "cm-blame",
      markers: (view) => view.state.field(blameField),
      domEventHandlers: {
        click(view, line) {
          const commit = commitAt(view, line.from);
          if (!commit) return false;
          handlers.onOpen(commit);
          return true;
        },
        contextmenu(view, line, event) {
          const commit = commitAt(view, line.from);
          if (!commit) return false;
          handlers.onMenu(event as MouseEvent, commit);
          return true;
        },
      },
    }),
  ];
}
