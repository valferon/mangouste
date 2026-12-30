/**
 * A stored map that every window edits: read marks, archives, pins, visits.
 *
 * Each window holds its own copy of these, and writing that copy back whole
 * erased whatever the other windows had changed since it was read: archive two
 * sessions in one window, one in the next, and the store held only the last. So
 * a change is applied to what is stored now, and a window hears about the
 * changes the others made.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { isRecord, readJson } from "./persist";

type Clean<T> = (raw: Record<string, unknown>) => Record<string, T>;

/** What a change makes of the stored map, or null when it changes nothing. */
export type Change<T> = (stored: Record<string, T>) => Record<string, T> | null;

/**
 * Keys whose last write the store refused, because it is full or blocked.
 *
 * What is stored is then older than what this window shows, and applying the
 * next change to it would drop every one made since.
 */
const refused = new Set<string>();

export function readShared<T>(key: string, clean: Clean<T>): Record<string, T> {
  return clean(readJson<Record<string, unknown>>(key, {}, isRecord));
}

/**
 * Apply one change to the stored map, write it, and return the map to show.
 *
 * `current` is this window's copy: returned untouched when nothing changes, so
 * React sees no update, and built on instead of the store after a refused write.
 */
export function updateShared<T>(
  key: string,
  clean: Clean<T>,
  current: Record<string, T>,
  change: Change<T>,
): Record<string, T> {
  const next = change(refused.has(key) ? current : readShared(key, clean));
  if (next === null) return current;
  try {
    // Not `writeJson`, which swallows the refusal this has to remember.
    localStorage.setItem(key, JSON.stringify(next));
    refused.delete(key);
  } catch {
    refused.add(key);
  }
  return next;
}

/**
 * One shared map as state, with the function that changes it.
 *
 * `clean` must be a stable function. The change runs once, here, and not inside
 * a state updater: it reads and writes the store, and React may run an updater
 * twice. Two changes in one tick still build on each other, since the second
 * reads what the first wrote.
 */
export function useSharedMap<T>(
  key: string,
  clean: Clean<T>,
): [Record<string, T>, (change: Change<T>) => void] {
  const [map, setMap] = useState(() => readShared(key, clean));
  const latest = useRef(map);

  const show = useCallback((next: Record<string, T>) => {
    latest.current = next;
    setMap(next);
  }, []);

  const update = useCallback(
    (change: Change<T>) => show(updateShared(key, clean, latest.current, change)),
    [key, clean, show],
  );

  // Another window changed it. `storage` fires only in the windows that did not
  // write, and nothing is written back, so two windows cannot echo each other.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      // A null key is the whole store being cleared.
      if (event.key === key || event.key === null) show(readShared(key, clean));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key, clean, show]);

  return [map, update];
}
