/**
 * What the palette is being asked, from the text in its box.
 *
 * One box with prefixes rather than three dialogs, as in VS Code: each chord
 * opens it with its own prefix, and typing over the prefix changes the question.
 */

export const COMMAND_PREFIX = ">";
export const LINE_PREFIX = ":";

export type PaletteQuery =
  | { mode: "open"; needle: string; line: number | null; column: number | null }
  | { mode: "command"; needle: string }
  | { mode: "line"; line: number | null; column: number | null };

const numberOr = (text: string | undefined): number | null => {
  const value = Number.parseInt(text ?? "", 10);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

export function parsePaletteQuery(text: string): PaletteQuery {
  const query = text.trim();
  if (query.startsWith(COMMAND_PREFIX)) {
    return { mode: "command", needle: query.slice(COMMAND_PREFIX.length).trim() };
  }
  if (query.startsWith(LINE_PREFIX)) {
    const [line, column] = query.slice(LINE_PREFIX.length).split(/[:,]/);
    return { mode: "line", line: numberOr(line), column: numberOr(column) };
  }
  // `App.tsx:12:3`, as a compiler or a stack trace prints it.
  const suffix = /^(.+?):(\d*)(?::(\d*))?$/.exec(query);
  if (!suffix) return { mode: "open", needle: query, line: null, column: null };
  return { mode: "open", needle: suffix[1], line: numberOr(suffix[2]), column: numberOr(suffix[3]) };
}
