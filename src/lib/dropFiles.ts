/**
 * What a file dropped on a chat becomes.
 *
 * Two things, by what the model can take: an image goes in as an image block,
 * the way a pasted screenshot does, and anything else (a source file, a log, a
 * folder) goes in as an `@` mention, the same reference the composer's own
 * `@` completion writes. The CLI reads a mention and attaches the file
 * itself, so a dropped 2 MB log is a path in the draft, not 2 MB of draft.
 *
 * Pure: the drop itself, the stat and the image read are the caller's.
 */

import { relativePath } from "./paths";

export type DropKind = "file" | "dir";

/** Formats a stream-json image block accepts. SVG is text, and goes in as a mention. */
const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.test(path);
}

/**
 * The mention for `path`, as the session in `cwd` should read it.
 *
 * Relative inside the session's folder, absolute outside it. Spaces are
 * escaped with a backslash: the CLI's mention pattern is
 * `@((?:[^\s\\]|\\ )+)`, so a bare space would end the path there.
 */
export function mentionFor(path: string, cwd: string, dir = false): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const shown = relativePath(cwd, trimmed);
  const escaped = shown.replace(/ /g, "\\ ");
  return `@${escaped}${dir && !escaped.endsWith("/") ? "/" : ""}`;
}

/**
 * The draft with `mentions` written in at the caret.
 *
 * Space-separated, with one space before them when the caret touches a word
 * and one after so typing can carry on. A space already on either side is
 * used rather than doubled. A web link dropped beside files goes in the same
 * way, as its own text.
 */
export function insertMentions(
  draft: string,
  caret: number,
  mentions: string[],
): { draft: string; caret: number } {
  const at = Math.min(Math.max(caret, 0), draft.length);
  if (mentions.length === 0) return { draft, caret: at };
  const head = draft.slice(0, at);
  const tail = draft.slice(at);
  const before = head === "" || /\s$/.test(head) ? "" : " ";
  // A space or tab already there is reused; a newline is not one to type on.
  const after = /^[ \t]/.test(tail) ? "" : " ";
  const inserted = `${before}${mentions.join(" ")}${after}`;
  // When the tail already starts with a space, the caret lands past it.
  const caretAfter = head.length + inserted.length + (after === "" ? 1 : 0);
  return { draft: `${head}${inserted}${tail}`, caret: caretAfter };
}

export interface DropPlan {
  /** Image files, to read and attach. */
  images: string[];
  /** Everything else, to mention. */
  mentions: { path: string; dir: boolean }[];
}

/**
 * Split a drop by what each path is on disk.
 *
 * `kindOf` answers from a stat: a folder named `assets.png` is still a folder,
 * and a path that has gone since the drag started is left out rather than
 * mentioned.
 */
export function partitionDrop(paths: string[], kindOf: (path: string) => DropKind | null): DropPlan {
  const plan: DropPlan = { images: [], mentions: [] };
  for (const path of paths) {
    const kind = kindOf(path);
    if (kind === null) continue;
    if (kind === "file" && isImagePath(path)) plan.images.push(path);
    else plan.mentions.push({ path, dir: kind === "dir" });
  }
  return plan;
}
