import type { FileStatus } from "./types";

/** What git has to say about one row of the file tree. */
export type GitMark = "conflict" | "modified" | "renamed" | "added" | "untracked";

/** Marks by absolute path, folders included. */
export type GitMarks = ReadonlyMap<string, GitMark>;

/** Shared, so "no repo" and "nothing changed" are one identity to React. */
export const NO_MARKS: GitMarks = new Map();

/** Which mark a folder shows when its files disagree. Higher wins. */
const WEIGHT: Record<GitMark, number> = {
  conflict: 4,
  modified: 3,
  renamed: 2,
  added: 1,
  untracked: 0,
};

const LETTER: Record<GitMark, string> = {
  conflict: "!",
  modified: "M",
  renamed: "R",
  added: "A",
  untracked: "U",
};

/** The one character a file's row ends with. */
export function markLetter(mark: GitMark): string {
  return LETTER[mark];
}

/** The porcelain codes for an unmerged path that do not contain a `U`. */
const UNMERGED = new Set(["AA", "DD"]);

function markOf(code: string): GitMark {
  if (code === "??") return "untracked";
  if (code.includes("U") || UNMERGED.has(code)) return "conflict";
  if (code.includes("R") || code.includes("C")) return "renamed";
  if (code.startsWith("A")) return "added";
  return "modified";
}

/**
 * The marks for a repo's status, for its files and every folder over them.
 *
 * Folders carry a mark because the tree opens collapsed: a change three levels
 * down would otherwise show nowhere. A deleted file has no row, so what its
 * folders show is the only trace of it, and to them it is a modification.
 */
export function gitMarks(root: string, files: readonly FileStatus[]): GitMarks {
  const base = root.endsWith("/") ? root.slice(0, -1) : root;
  const marks = new Map<string, GitMark>();
  for (const file of files) {
    const mark = markOf(file.code);
    // A nested repo comes back as `dir/`.
    const path = file.path.endsWith("/") ? file.path.slice(0, -1) : file.path;
    marks.set(`${base}/${path}`, mark);
    for (let cut = path.lastIndexOf("/"); cut > 0; cut = path.lastIndexOf("/", cut - 1)) {
      const dir = `${base}/${path.slice(0, cut)}`;
      const held = marks.get(dir);
      // Whatever marked this folder also marked the ones above it, at least as
      // heavily, so the climb can stop here. Keeps ten thousand new files in
      // one folder at one step each.
      if (held !== undefined && WEIGHT[held] >= WEIGHT[mark]) break;
      marks.set(dir, mark);
    }
  }
  return marks;
}

/** Whether two reads say the same thing, so an idle poll re-renders nothing. */
export function sameMarks(a: GitMarks, b: GitMarks): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [path, mark] of a) {
    if (b.get(path) !== mark) return false;
  }
  return true;
}
