import { baseName } from "./paths";

/**
 * What a request to close the window comes to: go ahead, or hold it and ask
 * about these files.
 *
 * An unsaved buffer lives only in its editor, so a window that closes over one
 * loses the edits. Closing the tab always asked; File > Exit and the window's
 * own button did not.
 */
export type CloseDecision = { close: true } | { close: false; files: string[] };

export function closeDecision(dirtyFiles: Readonly<Record<string, boolean>>): CloseDecision {
  const files = Object.keys(dirtyFiles).filter((path) => dirtyFiles[path]);
  return files.length === 0 ? { close: true } : { close: false, files };
}

/**
 * Save every file, one after the other, and return the ones that did not land.
 *
 * All of them are tried: a conflict in the first is no reason to leave the
 * second unwritten. A file with no saver counts as not saved, since the window
 * is about to take its buffer with it.
 */
export async function saveAll(
  files: readonly string[],
  saverOf: (path: string) => (() => Promise<boolean>) | undefined,
): Promise<string[]> {
  const left: string[] = [];
  for (const path of files) {
    const landed = await (saverOf(path)?.() ?? Promise.resolve(false)).catch(() => false);
    if (!landed) left.push(path);
  }
  return left;
}

/**
 * The prompt being written in the Prompts sidebar, among the unsaved files.
 *
 * It is lost the same way, with its window, so it is asked about in the same
 * place. Not a path, and cannot be one: those are absolute.
 */
export const PROMPT_DRAFT = "prompt:draft";

export const unsavedName = (key: string): string =>
  key === PROMPT_DRAFT ? "Prompt" : baseName(key);
