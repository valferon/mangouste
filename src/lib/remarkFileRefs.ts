/**
 * A remark plugin that turns the paths in Claude's prose into `file-ref` elements.
 *
 * remark-gfm already links the URLs it recognises. The paths in prose (the
 * "I updated src/lib/paths.ts" that is not in backticks) were plain text.
 * This walks the text nodes outside links and code, splits them with
 * `linkify`, and wraps each path candidate in an mdast node whose `hName`
 * makes it a `<file-ref>` element. `Markdown` renders that element, and only
 * as a link once the path is known to exist.
 *
 * The walk is written out rather than pulled from `unist-util-visit`: it is a
 * few lines, and the package is only here as someone else's dependency.
 */

import { linkify } from "./linkify";

/** The slice of mdast this walk touches. */
export interface MdNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

/** Nodes whose text is not prose to search: already links, or code. */
const SKIP = new Set(["link", "linkReference", "definition", "code", "inlineCode", "html"]);

function split(value: string): MdNode[] | null {
  const segments = linkify(value);
  if (segments.every((segment) => segment.kind === "text")) return null;
  return segments.map((segment): MdNode => {
    if (segment.kind === "text") return { type: "text", value: segment.text };
    if (segment.kind === "url") {
      return { type: "link", url: segment.href, title: null, children: [{ type: "text", value: segment.text }] };
    }
    return {
      type: "fileRef",
      data: {
        hName: "file-ref",
        hProperties: {
          dataPath: segment.path,
          dataLine: segment.line === null ? "" : String(segment.line),
          dataColumn: segment.column === null ? "" : String(segment.column),
        },
      },
      children: [{ type: "text", value: segment.text }],
    };
  });
}

/** Rewrite `tree` in place, as remark transformers do. */
export function transformFileRefs(tree: MdNode): void {
  const children = tree.children;
  if (!children || SKIP.has(tree.type)) return;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child.type === "text" && typeof child.value === "string") {
      const replaced = split(child.value);
      if (replaced) {
        children.splice(index, 1, ...replaced);
        index += replaced.length - 1;
      }
    } else {
      transformFileRefs(child);
    }
  }
}

/** The plugin, for `remarkPlugins`. */
export function remarkFileRefs() {
  return (tree: MdNode) => transformFileRefs(tree);
}
