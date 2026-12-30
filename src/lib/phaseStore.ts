/**
 * The transport phase of the chat in front — `idle`, `thinking`, `writing`,
 * `preparing tool · Bash` — for the status bar.
 *
 * A module store rather than App state, because of what writes it: the front
 * pane reports a phase on every stream delta, and with the value in App's
 * `useState` every one of those re-ran the whole workbench render to move a
 * few characters in one status-bar span. Here only the span subscribes, so a
 * delta costs exactly the span.
 *
 * Per window by construction: each webview has its own module instance, and
 * each window has its own front tab.
 */

import { useSyncExternalStore } from "react";

let phase = "idle";
let version = 0;
const listeners = new Set<() => void>();

/** What the front pane last reported. */
export function currentPhase(): string {
  return phase;
}

/** A stable setter, so a pane can hold it as a prop without re-rendering. */
export function setPhase(next: string): void {
  if (next === phase) return;
  phase = next;
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): number {
  return version;
}

/** The phase, re-rendering only the caller when it moves. */
export function usePhase(): string {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return phase;
}
