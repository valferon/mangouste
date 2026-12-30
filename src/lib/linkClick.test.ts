import { describe, expect, it } from "vitest";
import { selectionBlocks } from "./linkClick";

const link = {} as Node;

/** A selection over `touched`, as `window.getSelection()` would report it. */
const selection = (isCollapsed: boolean, touched: Node | null) => ({
  isCollapsed,
  containsNode: (node: Node, partial?: boolean) => partial === true && node === touched,
});

describe("selectionBlocks", () => {
  it("lets a click through while text elsewhere is selected", () => {
    // WebKit keeps an older selection when the press lands on an `<a href>`, so
    // copying some text and then clicking a URL arrives here not collapsed.
    expect(selectionBlocks(selection(false, {} as Node), link)).toBe(false);
  });

  it("blocks the release of a drag that selected the link itself", () => {
    expect(selectionBlocks(selection(false, link), link)).toBe(true);
  });

  it("does not block with no selection, or only a caret", () => {
    expect(selectionBlocks(null, link)).toBe(false);
    expect(selectionBlocks(selection(true, link), link)).toBe(false);
  });
});
