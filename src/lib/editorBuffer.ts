/**
 * What an editor tab holds of the file behind it.
 *
 * The editor has `\n` between lines whatever the file uses, so the
 * draft can only ever be compared with, searched as and reloaded over text in
 * that form. The file's own line endings are therefore taken off when it is
 * read and put back when it is written: written as the field has it, one
 * keystroke in a CRLF file changed every line of it.
 */

import { detectEol, toDiskText, type Eol } from "./editorFacts";
import { asFieldText } from "./matchTarget";

export interface SavedBuffer {
  /** The file as the editor holds it. What a draft is compared with. */
  text: string;
  /** The file as it was read or last written, byte for byte. */
  raw: string;
  /** The mtime those bytes were read at, which a save has to carry. */
  modifiedMs: number;
  /** The line ending a save writes. */
  eol: Eol;
  /**
   * The file has more than one kind of line ending, so writing an edited draft
   * settles it on `eol` and changes lines nobody touched.
   */
  mixed: boolean;
}

export function bufferOf(file: { content: string; modifiedMs: number }): SavedBuffer {
  const text = asFieldText(file.content);
  const eol = detectEol(file.content);
  return {
    text,
    raw: file.content,
    modifiedMs: file.modifiedMs,
    eol,
    // Asked of the round trip itself, so a stray `\r` counts as well.
    mixed: toDiskText(text, eol) !== file.content,
  };
}

/**
 * The text a save writes for this draft.
 *
 * A draft nobody changed goes back exactly as it was read, which is what keeps
 * Ctrl+S on a clean buffer from settling a mixed file's line endings.
 */
export function textToWrite(saved: SavedBuffer, draft: string): string {
  return draft === saved.text ? saved.raw : toDiskText(draft, saved.eol);
}

/** What is on disk once this draft has been written. */
export function writtenBuffer(saved: SavedBuffer, draft: string, modifiedMs: number): SavedBuffer {
  return {
    text: draft,
    raw: textToWrite(saved, draft),
    modifiedMs,
    // Kept rather than read back off the text, which may have no line left to
    // read it from.
    eol: saved.eol,
    mixed: saved.mixed && draft === saved.text,
  };
}

/** Whether a re-read should replace the buffer: disk moved, and no edit is lost. */
export function shouldReplace(
  saved: SavedBuffer | null,
  dirty: boolean,
  modifiedMs: number,
): boolean {
  return saved !== null && !dirty && saved.modifiedMs !== modifiedMs;
}
