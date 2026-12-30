import { SearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { COUNT_CAP, matchCounter } from "./findPanel";

const state = (doc: string, from = 0, to = from) =>
  EditorState.create({ doc, selection: { anchor: from, head: to } });

const countMatches = (at: EditorState, query: SearchQuery) => matchCounter()(at, query);

describe("matchCounter", () => {
  it("reads the text again only when it or the query is another", () => {
    const count = matchCounter();
    const cat = new SearchQuery({ search: "cat" });
    const start = state("cat cat dog");
    expect(count(start, cat)).toEqual({ current: 0, total: 2, capped: false });
    const second = start.update({ selection: { anchor: 4, head: 7 } }).state;
    expect(count(second, cat)).toEqual({ current: 2, total: 2, capped: false });
    expect(count(second, new SearchQuery({ search: "dog" })).total).toBe(1);
    const edited = second.update({ changes: { from: 0, insert: "cat " } }).state;
    expect(count(edited, cat)).toEqual({ current: 3, total: 3, capped: false });
  });

  it("counts, and says which one is selected", () => {
    const doc = "cat dog cat\ncat";
    const query = new SearchQuery({ search: "cat" });
    expect(countMatches(state(doc), query)).toEqual({ current: 0, total: 3, capped: false });
    expect(countMatches(state(doc, 8, 11), query)).toEqual({ current: 2, total: 3, capped: false });
  });

  it("honours case, whole words and regex", () => {
    const doc = "Cat cat category";
    const total = (config: ConstructorParameters<typeof SearchQuery>[0]) =>
      countMatches(state(doc), new SearchQuery(config)).total;
    expect(total({ search: "cat" })).toBe(3);
    expect(total({ search: "cat", caseSensitive: true })).toBe(2);
    expect(total({ search: "cat", wholeWord: true })).toBe(2);
    expect(total({ search: "c.t\\b", regexp: true })).toBe(2);
  });

  it("stops counting at the cap", () => {
    const found = countMatches(state("a".repeat(COUNT_CAP + 5)), new SearchQuery({ search: "a" }));
    expect(found).toEqual({ current: 0, total: COUNT_CAP, capped: true });
  });
});
