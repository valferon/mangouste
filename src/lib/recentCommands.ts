/** The commands last run from the palette, which lists them first. */

import { KEYS, readJson, writeJson } from "./persist";

const KEPT = 6;

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** Ids, latest first. Read from storage each time: another window writes it too. */
export const recentCommands = (): string[] => readJson(KEYS.prefs.recentCommands, [], isStrings);

export function noteCommandUsed(id: string): void {
  writeJson(KEYS.prefs.recentCommands, [id, ...recentCommands().filter((known) => known !== id)].slice(0, KEPT));
}
