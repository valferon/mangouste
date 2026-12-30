/**
 * When each session was last on screen, for the tab sweep.
 *
 * Not the read mark. The rail leaves a turn that ends in the open pane unread
 * until its row is clicked, on purpose, so a mark is older than anything said
 * after the session was opened. Judged by it alone, every session you had
 * actually worked in looked unread for good and its tab was never retired.
 *
 * Stored, because the launch sweep needs it for the tabs a restart restores,
 * and shared by every window. Read on demand and never rendered, so it is no
 * React state.
 */

import { KEYS, isRecord, readJson, writeJson } from "./persist";

const KEY = KEYS.overlay.sessionsShown;

/** Far more than a tab strip holds; the oldest go first. */
export const SHOWN_KEEP = 500;

export function readShown(): Record<string, number> {
  const raw = readJson<Record<string, unknown>>(KEY, {}, isRecord);
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, number] => Number.isFinite(entry[1])),
  );
}

/** Record that these sessions were on screen until `now`. */
export function noteShown(ids: readonly string[], now: number): void {
  if (ids.length === 0) return;
  const shown = { ...readShown(), ...Object.fromEntries(ids.map((id) => [id, now])) };
  const kept = Object.entries(shown)
    .sort((a, b) => b[1] - a[1])
    .slice(0, SHOWN_KEEP);
  writeJson(KEY, Object.fromEntries(kept));
}

export interface SeenFacts {
  lastActivityMs: number;
  /** The read overlay has it as read at this watermark. */
  reviewed: boolean;
  /** "Mark unread" is standing. */
  markedUnread: boolean;
  /** When the overlay last recorded it as opened, or 0 for never. */
  seenAt: number;
  /** When it was last on screen, if that is known. */
  shownAt: number | undefined;
}

/**
 * Whether you have seen everything in a session, as far as closing its tab goes.
 *
 * Asking for it back outranks having had it on screen. One that was opened at
 * some point and has no time on screen counts as seen: it was in front when the
 * app quit, or was last open before these times were kept, and nothing ran in it
 * after that.
 */
export function hasBeenSeen(facts: SeenFacts): boolean {
  if (facts.markedUnread) return false;
  if (facts.reviewed) return true;
  if (facts.shownAt === undefined) return facts.seenAt > 0;
  return facts.lastActivityMs <= facts.shownAt;
}
