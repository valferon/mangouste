/** What can be done to a prompt that waits for a click. */

import type { MenuEntry } from "../lib/menu";
import { movePrompt, updatePrompt, type QuickPrompt } from "../lib/quickPrompts";
import type { ChangePrompts } from "../lib/usePrompts";

export interface ButtonActions {
  onRun: (prompt: QuickPrompt) => void;
  onEdit: (prompt: QuickPrompt) => void;
  onDuplicate: (prompt: QuickPrompt) => void;
  /** Ask first: the row turns into the question. */
  onDelete: (prompt: QuickPrompt) => void;
}

/** Whether a move would change what is on screen, for greying the menu row. */
const canMove = (prompts: readonly QuickPrompt[], id: string, delta: -1 | 1): boolean =>
  movePrompt(prompts, id, delta).some((prompt, at) => prompt.id !== prompts[at].id);

/** Flip "send on click", on what the list holds now and not on what the menu opened over. */
const toggleSubmit = (prompts: QuickPrompt[], id: string): QuickPrompt[] => {
  const prompt = prompts.find((entry) => entry.id === id);
  return prompt ? updatePrompt(prompts, id, { ...prompt, submit: !prompt.submit }) : prompts;
};

export const buttonMenu = (
  prompt: QuickPrompt,
  prompts: readonly QuickPrompt[],
  change: ChangePrompts,
  /** Some are hidden, so a move could be past one of those and show nothing. */
  filtering: boolean,
  actions: ButtonActions,
): MenuEntry[] => [
  { label: prompt.submit ? "Send" : "Paste into Session", run: () => actions.onRun(prompt) },
  !prompt.newSession && {
    label: "Run in a New Session",
    run: () => actions.onRun({ ...prompt, newSession: true }),
  },
  "separator",
  { label: "Edit…", run: () => actions.onEdit(prompt) },
  { label: "Duplicate…", run: () => actions.onDuplicate(prompt) },
  {
    label: prompt.submit ? "Paste Only, Don't Send" : "Send on Click",
    run: () => change((current) => toggleSubmit(current, prompt.id)),
  },
  {
    label: "Move Up",
    disabled: filtering || !canMove(prompts, prompt.id, -1),
    run: () => change((current) => movePrompt(current, prompt.id, -1)),
  },
  {
    label: "Move Down",
    disabled: filtering || !canMove(prompts, prompt.id, 1),
    run: () => change((current) => movePrompt(current, prompt.id, 1)),
  },
  "separator",
  { label: "Delete", danger: true, run: () => actions.onDelete(prompt) },
];
