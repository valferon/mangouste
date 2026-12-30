/**
 * Whether editors wrap long lines. One switch for every open file, as the blame
 * column is: a store, so the editors already mounted hear about it.
 */

import { KEYS, readBoolean, writeBoolean } from "./persist";

let on = readBoolean(KEYS.prefs.wordWrap, false);
const listeners = new Set<() => void>();

export const wordWrap = (): boolean => on;

export function setWordWrap(next: boolean): void {
  if (on === next) return;
  on = next;
  writeBoolean(KEYS.prefs.wordWrap, next);
  for (const listener of listeners) listener();
}

export function subscribeWordWrap(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
