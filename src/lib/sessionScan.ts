/**
 * Which session scans are worth telling the workbench about.
 *
 * Every scan is a fresh array, and everything downstream keys off its identity:
 * handing up one that found nothing new re-sorts the rail and re-renders the
 * app, on every ping of a watcher that fires for any session's appends.
 *
 * Some of what hangs off the array is a clock, though: the age and heat on each
 * row, which visited repos are recent enough to list, and the sweep that closes
 * tabs gone quiet. None of those change on disk, so an unchanged scan still goes
 * through once the last one shown is old enough for them to have moved.
 */

import { jsonEqual } from "./jsonEqual";
import type { ProjectGroup } from "./types";

/**
 * How old the scan on show may get before an equal one replaces it.
 *
 * Just under two of the rail's 15 s polls, so the second one always passes and
 * an age counted in minutes is never more than one step behind.
 */
export const AGE_REFRESH_MS = 25_000;

export interface Scan {
  groups: ProjectGroup[];
  /** When these groups were handed on. */
  atMs: number;
}

/** The scan to show: `shown` itself when `scanned` has nothing to add to it. */
export function nextScan(shown: Scan | null, scanned: ProjectGroup[], now: number): Scan {
  if (
    shown !== null &&
    now - shown.atMs < AGE_REFRESH_MS &&
    jsonEqual(shown.groups, scanned)
  ) {
    return shown;
  }
  return { groups: scanned, atMs: now };
}
