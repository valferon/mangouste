/**
 * Whether an Escape that reached the window means "stop this turn".
 *
 * The listener is on the window because the key has to work with focus anywhere
 * in the app. That also hands it every Escape meant for something else: the one
 * that cancels a tab rename, a note or a branch filter closed the field and cut
 * the turn off with it, since those fields do not mark the key as handled. So a
 * key typed in a field outside the chat belongs to that field, whether or not
 * it says so. The pane's own composer is the exception: Escape there is how a
 * turn is stopped.
 */

/** What counts as a field, for `Element.closest` on the key's target. */
export const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export function escapeInterrupts(press: {
  /** Something nearer the key already acted on it. */
  defaultPrevented: boolean;
  /** The key was pressed in a field. */
  editable: boolean;
  /** The key was pressed inside the pane whose turn is running. */
  insidePane: boolean;
}): boolean {
  if (press.defaultPrevented) return false;
  return press.insidePane || !press.editable;
}
