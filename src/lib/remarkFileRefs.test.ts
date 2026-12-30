import { describe, expect, it } from "vitest";
import { transformFileRefs, type MdNode } from "./remarkFileRefs";

const text = (value: string): MdNode => ({ type: "text", value });
const para = (...children: MdNode[]): MdNode => ({ type: "paragraph", children });
const root = (...children: MdNode[]): MdNode => ({ type: "root", children });

describe("transformFileRefs", () => {
  it("wraps a path in prose in a file-ref element", () => {
    const tree = root(para(text("I edited src/lib/paths.ts:42 today.")));
    transformFileRefs(tree);
    expect(tree.children?.[0].children).toEqual([
      text("I edited "),
      {
        type: "fileRef",
        data: {
          hName: "file-ref",
          hProperties: { dataPath: "src/lib/paths.ts", dataLine: "42", dataColumn: "" },
        },
        children: [text("src/lib/paths.ts:42")],
      },
      text(" today."),
    ]);
  });

  it("makes a stray URL a link", () => {
    const tree = root(para(text("see https://x.io/a.")));
    transformFileRefs(tree);
    expect(tree.children?.[0].children).toEqual([
      text("see "),
      { type: "link", url: "https://x.io/a", title: null, children: [text("https://x.io/a")] },
      text("."),
    ]);
  });

  it("leaves links, code and plain prose alone", () => {
    const link: MdNode = { type: "link", url: "https://x.io", children: [text("src/a.ts")] };
    const code: MdNode = { type: "code", value: "src/a.ts" };
    const plain = para(text("nothing here"));
    const tree = root(para(link), code, plain);
    const before = JSON.stringify(tree);
    transformFileRefs(tree);
    expect(JSON.stringify(tree)).toBe(before);
  });

  it("reaches text nested in emphasis, lists and tables", () => {
    const tree = root({
      type: "list",
      children: [
        {
          type: "listItem",
          children: [para({ type: "strong", children: [text("README.md")] })],
        },
      ],
    });
    transformFileRefs(tree);
    const strong = tree.children?.[0].children?.[0].children?.[0].children?.[0];
    expect(strong?.children?.[0]).toMatchObject({ type: "fileRef" });
  });
});
