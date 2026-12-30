/**
 * Find and replace in the open file.
 *
 * CodeMirror's own panel works, but it is a row of labelled checkboxes across
 * the full width. This is the box every editor has settled on: floating in the
 * top right corner, a count that says where you are, toggles that fit in the
 * field, and the replace row folded away until it is asked for.
 */

import {
  RegExpCursor,
  SearchCursor,
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  setSearchQuery,
} from "@codemirror/search";
import { StateEffect, StateField, type EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView, runScopeHandlers, type Command, type Panel, type ViewUpdate } from "@codemirror/view";

/** Matches past this are not counted; the box says so with a `+`. */
export const COUNT_CAP = 10_000;

export interface MatchCount {
  /** 1-based place of the selected match, or 0 when none is. */
  current: number;
  total: number;
  capped: boolean;
}

/** Where a query matches in one version of a document, in order. */
interface Found {
  doc: Text;
  query: SearchQuery;
  spans: ReadonlyArray<{ from: number; to: number }>;
  capped: boolean;
}

function findAll(state: EditorState, query: SearchQuery): Found {
  const spans: { from: number; to: number }[] = [];
  const cursor = query.getCursor(state) as SearchCursor | RegExpCursor;
  for (let step = cursor.next(); !step.done; step = cursor.next()) {
    if (spans.length >= COUNT_CAP) return { doc: state.doc, query, spans, capped: true };
    spans.push({ from: step.value.from, to: step.value.to });
  }
  return { doc: state.doc, query, spans, capped: false };
}

/** Which of the matches, from 1, is exactly `from` to `to`, or 0. */
function placeOf(spans: Found["spans"], from: number, to: number): number {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (spans[mid].from < from) low = mid + 1;
    else if (spans[mid].from > from) high = mid - 1;
    else return spans[mid].to === to ? mid + 1 : 0;
  }
  return 0;
}

/**
 * Counts how many matches there are, and which of them the selection is on.
 *
 * The last search is kept: going from match to match, or moving the caret, is
 * the same text and the same query, and reading a long file through again for
 * each was most of what the key cost.
 */
export function matchCounter(): (state: EditorState, query: SearchQuery) => MatchCount {
  let found: Found | null = null;
  return (state, query) => {
    // The document by identity: it is replaced by every edit and by nothing else.
    if (found === null || found.doc !== state.doc || !found.query.eq(query)) found = findAll(state, query);
    const { from, to } = state.selection.main;
    const { spans, capped } = found;
    return { current: placeOf(spans, from, to), total: spans.length, capped };
  };
}

/** The regex engine's own complaint, trimmed of the pattern it repeats back. */
function regexError(pattern: string): string {
  try {
    new RegExp(pattern, "u");
    return "Invalid regular expression";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const showReplace = StateEffect.define<boolean>();
const replaceShown = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(showReplace)) return effect.value;
    return value;
  },
});

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  attributes: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function createFindPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);
  const countMatches = matchCounter();

  const dom = make("div", "cm-find", { role: "search" });
  const expand = make("button", "cm-find-expand", { type: "button", title: "Toggle replace (Ctrl+H)" });

  const field = (placeholder: string) =>
    make("input", "cm-find-input", {
      placeholder,
      "aria-label": placeholder,
      spellcheck: "false",
      autocomplete: "off",
    });
  const find = field("Find");
  // What `openSearchPanel` focuses and selects.
  find.setAttribute("main-field", "true");
  const replace = field("Replace");

  const icon = (label: string, title: string, run: () => void) => {
    const element = make("button", "cm-find-button", { type: "button", title });
    element.textContent = label;
    element.addEventListener("click", run);
    return element;
  };
  const toggle = (label: string, title: string, name: "caseSensitive" | "wholeWord" | "regexp") => {
    const element = make("button", "cm-find-toggle", { type: "button", title });
    element.textContent = label;
    element.addEventListener("click", () => {
      commit({ [name]: !query[name] });
      find.focus();
    });
    return element;
  };

  const caseToggle = toggle("Aa", "Match case", "caseSensitive");
  const wordToggle = toggle("ab", "Whole word", "wholeWord");
  const regexToggle = toggle(".*", "Regular expression", "regexp");
  const count = make("span", "cm-find-count", { "aria-live": "polite" });
  const previous = icon("↑", "Previous match (Shift+Enter)", () => findPrevious(view));
  const next = icon("↓", "Next match (Enter)", () => findNext(view));
  const close = icon("×", "Close (Escape)", () => dismiss());
  const one = icon("Replace", "Replace this match (Enter)", () => replaceNext(view));
  const all = icon("All", "Replace every match (Ctrl+Alt+Enter)", () => replaceAll(view));
  one.classList.add("cm-find-text-button");
  all.classList.add("cm-find-text-button");

  const box = make("div", "cm-find-box");
  box.append(find, caseToggle, wordToggle, regexToggle);
  const top = make("div", "cm-find-row");
  top.append(box, count, previous, next, close);
  const bottom = make("div", "cm-find-row cm-find-replace");
  bottom.append(replace, one, all);
  const rows = make("div", "cm-find-rows");
  rows.append(top, bottom);
  dom.append(expand, rows);

  function dismiss() {
    closeSearchPanel(view);
    view.focus();
  }

  function commit(change: Partial<Pick<SearchQuery, "caseSensitive" | "wholeWord" | "regexp">> = {}) {
    const wanted = new SearchQuery({
      search: find.value,
      replace: replace.value,
      caseSensitive: query.caseSensitive,
      wholeWord: query.wholeWord,
      regexp: query.regexp,
      // `\n` in a literal search is a backslash and an n, as it is in the
      // sidebar's search; in a regex the engine reads it itself.
      literal: true,
      ...change,
    });
    if (wanted.eq(query)) return;
    query = wanted;
    view.dispatch({ effects: setSearchQuery.of(wanted) });
    if (wanted.valid) landOnFirst();
  }

  /** A new query selects the first match from the caret, as you type it. */
  function landOnFirst() {
    const { from } = view.state.selection.main;
    const at = query.getCursor(view.state, from).next();
    const hit = at.done ? query.getCursor(view.state).next() : at;
    if (hit.done) return;
    view.dispatch({
      selection: { anchor: hit.value.from, head: hit.value.to },
      effects: EditorView.scrollIntoView(hit.value.from, { y: "nearest", yMargin: 80 }),
    });
  }

  function draw() {
    const open = view.state.field(replaceShown);
    dom.dataset.replace = String(open);
    expand.textContent = open ? "▾" : "▸";
    expand.setAttribute("aria-expanded", String(open));
    caseToggle.dataset.active = String(query.caseSensitive);
    wordToggle.dataset.active = String(query.wholeWord);
    regexToggle.dataset.active = String(query.regexp);

    const bad = query.search !== "" && !query.valid;
    const found = query.search === "" || bad ? null : countMatches(view.state, query);
    const none = found !== null && found.total === 0;
    box.dataset.error = String(bad || none);
    count.textContent = bad
      ? "Invalid"
      : found === null
        ? ""
        : none
          ? "No results"
          : `${found.current || "?"} of ${found.total}${found.capped ? "+" : ""}`;
    count.title = bad ? regexError(query.search) : "";
    const usable = found !== null && found.total > 0;
    for (const element of [previous, next, one, all]) element.disabled = !usable;
  }

  expand.addEventListener("click", () => {
    view.dispatch({ effects: showReplace.of(!view.state.field(replaceShown)) });
  });
  find.addEventListener("input", () => commit());
  replace.addEventListener("input", () => commit());
  dom.addEventListener("keydown", (event) => {
    if (runScopeHandlers(view, event, "search-panel")) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    } else if (event.key === "Enter" && event.target === find) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === "Enter" && event.target === replace) {
      event.preventDefault();
      (event.ctrlKey && event.altKey ? replaceAll : replaceNext)(view);
    }
  });

  find.value = query.search;
  replace.value = query.replace;

  return {
    dom,
    top: true,
    mount() {
      draw();
      find.select();
    },
    update(update: ViewUpdate) {
      for (const transaction of update.transactions) {
        for (const effect of transaction.effects) {
          if (effect.is(setSearchQuery) && !effect.value.eq(query)) {
            query = effect.value;
            find.value = query.search;
            replace.value = query.replace;
          }
        }
      }
      if (update.docChanged || update.selectionSet || update.transactions.some((t) => t.effects.length > 0)) {
        draw();
      }
    },
  };
}

/** Ctrl+F: the box, seeded with a selection that is on one line. */
export const openFind: Command = (view) => {
  view.dispatch({ effects: showReplace.of(false) });
  return openSearchPanel(view);
};

/** Ctrl+H: the same, with the replace row open. */
export const openReplace: Command = (view) => {
  if (view.state.readOnly) return openFind(view);
  openSearchPanel(view);
  view.dispatch({ effects: showReplace.of(true) });
  return true;
};

export const findPanel: Extension = [
  replaceShown,
  search({
    top: true,
    createPanel: createFindPanel,
    literal: true,
    scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: "nearest", yMargin: 80 }),
  }),
];
