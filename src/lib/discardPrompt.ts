/**
 * What the discard confirmation says, which is the last thing read before an
 * action nothing can take back. It has to name what goes, not count rows.
 */

import type { FileStatus } from "./types";

/** Folders spelled out before the rest become a number. */
const NAMED_FOLDERS = 5;

/** A porcelain code with no index letter and a `?` is an untracked path. */
export function isUntracked(file: Pick<FileStatus, "code">): boolean {
  return file.code.trim() === "??";
}

/**
 * Whether the row stands for a whole folder.
 *
 * git lists a new folder's files one by one, except for a repository nested in
 * this one, which it will not look inside: that stays one row ending in `/`.
 */
export function isFolder(file: Pick<FileStatus, "path">): boolean {
  return file.path.endsWith("/");
}

function folderLine(paths: string[]): string {
  if (paths.length === 1) return `The folder ${paths[0]} will be deleted with everything in it.`;
  const named = paths.slice(0, NAMED_FOLDERS).join(", ");
  const rest = paths.length > NAMED_FOLDERS ? ` and ${paths.length - NAMED_FOLDERS} more` : "";
  return `${paths.length} folders will be deleted with everything in them: ${named}${rest}`;
}

export function discardPrompt(files: readonly Pick<FileStatus, "path" | "code">[]): string {
  const untracked = files.filter(isUntracked);
  const folders = untracked.filter(isFolder).map((file) => file.path);
  const single = untracked.length - folders.length;
  // "3 files" would be the wrong noun once one of them is a folder.
  const noun = folders.length > 0 ? "items" : "files";
  const what = files.length === 1 ? files[0].path : `${files.length} ${noun}`;
  return [
    `Discard changes in ${what}? This cannot be undone.`,
    single > 0 && `${single} untracked file${single === 1 ? "" : "s"} will be deleted.`,
    folders.length > 0 && folderLine(folders),
  ]
    .filter(Boolean)
    .join("\n\n");
}
