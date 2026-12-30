/**
 * Saving a prompt from its editor, when the list has moved on underneath it.
 *
 * The editor reads the prompt once, on opening. By the time Save is pressed the
 * clock may have run it, another window may have changed it, and its row may
 * have paused it, so what is saved is what was changed in the editor and not
 * everything it happens to be showing.
 */

import { parseCron } from "./cron";
import {
  addPrompt,
  isInstant,
  normaliseDraft,
  updatePrompt,
  type QuickPrompt,
  type QuickPromptDraft,
} from "./quickPrompts";

/**
 * Fields that change together. When a prompt runs is one answer in four fields:
 * a repeat from here over a day from there would be a prompt with both.
 */
const EDIT_GROUPS: ReadonlyArray<ReadonlyArray<keyof QuickPromptDraft>> = [
  ["label"],
  ["text"],
  ["submit"],
  ["project"],
  ["permissionMode"],
  ["newSession", "schedule", "at", "session"],
];

/** Why `draft` cannot be saved, as a phrase, or null when it can. */
export function draftProblem(draft: QuickPromptDraft, gone: boolean, now: Date): string | null {
  if (draft.text.trim() === "") return "nothing to send yet";
  if (draft.schedule !== null) {
    if (draft.schedule.trim() === "") return "no schedule yet";
    const parsed = parseCron(draft.schedule);
    return parsed.ok ? null : `the schedule does not read: ${parsed.error}`;
  }
  if (draft.at === null) return null;
  if (!isInstant(draft.at)) return "no day and time yet";
  // Off the list with its time behind it: it ran. Put back as it is, it would
  // be due at once and run again.
  if (gone && Date.parse(draft.at) <= now.getTime()) return "its time has passed, so it needs a new one";
  return null;
}

/** `saved` with what was changed since `opened` laid over it. */
export function mergeEdit(
  opened: QuickPromptDraft,
  draft: QuickPromptDraft,
  saved: QuickPrompt,
): QuickPromptDraft {
  const { id: _, ...base } = saved;
  const changed = EDIT_GROUPS.filter((fields) =>
    fields.some((field) => draft[field] !== opened[field]),
  ).flat();
  return { ...base, ...Object.fromEntries(changed.map((field) => [field, draft[field]])) };
}

/** An editor's prompt: null for one not on the list yet, and what it opened with. */
export interface OpenEdit {
  id: string | null;
  initial: QuickPromptDraft;
}

/** The list with the edit saved, or null when it cannot be: see `draftProblem`. */
export function saveEdit(
  prompts: readonly QuickPrompt[],
  { id, initial }: OpenEdit,
  draft: QuickPromptDraft,
  now: Date,
  newId: string,
): QuickPrompt[] | null {
  const saved = id === null ? undefined : prompts.find((prompt) => prompt.id === id);
  const next = saved ? mergeEdit(initial, draft, saved) : draft;
  const gone = id !== null && saved === undefined;
  if (draftProblem(next, gone, now) !== null || normaliseDraft(next) === null) return null;
  return saved ? updatePrompt(prompts, saved.id, next) : addPrompt(prompts, next, newId);
}
