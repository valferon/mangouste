/**
 * What can be done to one scheduled prompt.
 *
 * One list for the right click and for the row's own button, so both offer the
 * same things.
 */

import { copyText } from "../lib/editing";
import type { MenuApi, MenuEntry } from "../lib/menu";
import type { QuickPrompt } from "../lib/quickPrompts";
import { isOverdue } from "../lib/schedulePlan";

export interface TimedActions {
  /** Run it now, in front. */
  onRun: (prompt: QuickPrompt) => void;
  onPause: (prompts: readonly QuickPrompt[], paused: boolean) => void;
  onEdit: (prompt: QuickPrompt) => void;
  onDuplicate: (prompt: QuickPrompt) => void;
  /** Ask first: the row turns into the question. */
  onDelete: (prompt: QuickPrompt) => void;
  /** Open the session a run went to. */
  onOpenSession: (sessionId: string) => void;
}

export const timedMenu = (
  prompt: QuickPrompt,
  session: string | null,
  now: Date,
  actions: TimedActions,
): MenuEntry[] => [
  { label: "Run Now", run: () => actions.onRun(prompt) },
  prompt.paused
    ? {
        label: isOverdue(prompt, now) ? "Resume (Runs at Once)" : "Resume",
        run: () => actions.onPause([prompt], false),
      }
    : { label: "Pause", run: () => actions.onPause([prompt], true) },
  session !== null && { label: "Open Last Run", run: () => actions.onOpenSession(session) },
  "separator",
  { label: "Edit…", run: () => actions.onEdit(prompt) },
  { label: "Duplicate…", run: () => actions.onDuplicate(prompt) },
  { label: "Copy Prompt", run: () => void copyText(prompt.text) },
  "separator",
  { label: "Delete", danger: true, run: () => actions.onDelete(prompt) },
];

/**
 * Open a row's menu: at the pointer for a right click, and under the button for
 * its own, which a key press can reach with no pointer to open it at.
 */
export function openRowMenu(
  menu: MenuApi,
  event: React.MouseEvent,
  items: MenuEntry[],
): void {
  if (event.type === "contextmenu") {
    menu.openContextMenu(event, items);
    return;
  }
  const at = event.currentTarget.getBoundingClientRect();
  menu.openMenu({ items, x: at.left, y: at.bottom + 2 });
}
