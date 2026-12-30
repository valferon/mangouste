import { javascript } from "@codemirror/lang-javascript";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { wordAtCaret, wordMatches } from "./wordMatches";

const at = (doc: string, anchor: number, head = anchor) =>
  EditorState.create({ doc, selection: { anchor, head }, extensions: javascript() });

const DOC = 'import { total } from "./sum";\nconst subtotal = total + total;';
const placesOf = (state: EditorState) => {
  const word = wordAtCaret(state);
  return word && wordMatches(state, word, [{ from: 0, to: state.doc.length }]);
};

describe("wordAtCaret", () => {
  it("is the name the caret is in or beside", () => {
    expect(wordAtCaret(at(DOC, DOC.indexOf("total") + 2))?.text).toBe("total");
    expect(wordAtCaret(at(DOC, DOC.indexOf("total")))?.text).toBe("total");
  });

  it("is nothing on a keyword, where every file opens", () => {
    // The others are not uses of it, and boxing every `import` says nothing.
    expect(wordAtCaret(at(DOC, 0))).toBeNull();
    expect(wordAtCaret(at(DOC, DOC.indexOf("const") + 2))).toBeNull();
  });

  it("is nothing for a selection, or a single letter", () => {
    expect(wordAtCaret(at(DOC, 9, 14))).toBeNull();
    expect(wordAtCaret(at("x + x", 0))).toBeNull();
  });
});

describe("wordMatches", () => {
  it("finds the whole word and not the end of a longer one", () => {
    const found = placesOf(at(DOC, DOC.indexOf("total") + 1));
    expect(found?.map(({ from }) => from)).toEqual([
      DOC.indexOf("total"),
      DOC.indexOf("total +"),
      DOC.lastIndexOf("total"),
    ]);
  });

  it("gives up on a word that is everywhere", () => {
    expect(placesOf(at("ab ".repeat(300), 1))).toEqual([]);
  });
});
