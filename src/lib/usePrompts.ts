/**
 * The saved prompts and their last runs, live, for the views that draw them.
 *
 * The list has several writers (this pane, that tab, another window, a session
 * scheduling a follow-up, the clock taking a one-off off it) and two views that
 * can be on screen together. So a view never writes back the list it is
 * showing: an edit is a function of the list, applied to what the store holds
 * at that moment.
 */

import { useCallback, useEffect, useState } from "react";
import {
  PROMPTS_CHANGED_EVENT,
  PROMPTS_KEY,
  readPrompts,
  writePrompts,
  type QuickPrompt,
} from "./quickPrompts";
import { readRuns, RUNS_CHANGED_EVENT, RUNS_KEY, type RunLedger } from "./runLedger";

/** A stored value that re-reads itself when this window or another writes it. */
function useStored<T>(key: string, changedEvent: string, read: () => T): T {
  const [value, setValue] = useState(read);
  useEffect(() => {
    const reread = () => setValue(read());
    // `storage` only fires in the windows that did not write.
    const onStorage = (event: StorageEvent) => {
      if (event.key === key) reread();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(changedEvent, reread);
    // A write between the first read and this line had nobody listening.
    reread();
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(changedEvent, reread);
    };
  }, [key, changedEvent, read]);
  return value;
}

export type ChangePrompts = (edit: (current: QuickPrompt[]) => QuickPrompt[]) => void;

export function usePrompts(): [QuickPrompt[], ChangePrompts] {
  const prompts = useStored(PROMPTS_KEY, PROMPTS_CHANGED_EVENT, readPrompts);
  const change = useCallback<ChangePrompts>((edit) => writePrompts(edit(readPrompts())), []);
  return [prompts, change];
}

export const useRuns = (): RunLedger => useStored(RUNS_KEY, RUNS_CHANGED_EVENT, readRuns);

/**
 * The time, re-read every `everyMs` while `active`, and at once on becoming
 * active: a view hidden for an hour must not come back an hour behind.
 */
export function useNow(everyMs: number, active = true): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs, active]);
  return now;
}
