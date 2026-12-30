import { useEffect, useState, type RefObject } from "react";

/** Everything Tab stops at. `offsetParent` weeds out what is not drawn. */
const TAB_STOPS =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab goes from `current`, or null to let the browser move it.
 *
 * Only the two ends are decided here. Focus that has left the dialog
 * altogether (`current` is -1) comes back in at whichever end Tab was heading.
 */
export function wrapTab(current: number, count: number, backwards: boolean): number | null {
  if (count === 0) return null;
  if (current < 0) return backwards ? count - 1 : 0;
  if (backwards && current === 0) return count - 1;
  if (!backwards && current === count - 1) return 0;
  return null;
}

/**
 * Keep the keyboard inside a dialog while it is open, and give it back after.
 *
 * Without the first half, typing after opening a dialog lands in the editor
 * behind it. Without the second, closing one leaves focus on the page itself,
 * and the next keystroke goes nowhere.
 */
export function useDialogFocus(panel: RefObject<HTMLElement | null>): void {
  // While rendering, not in the effect: a button with `autoFocus` has taken the
  // focus by the time an effect could ask who had it.
  const [before] = useState(() => document.activeElement);
  useEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const stops = [...dialog.querySelectorAll<HTMLElement>(TAB_STOPS)].filter(
        (stop) => stop.offsetParent !== null,
      );
      const at = stops.findIndex((stop) => stop === document.activeElement);
      const next = wrapTab(at, stops.length, event.shiftKey);
      if (next === null) return;
      event.preventDefault();
      stops[next].focus();
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => {
      dialog.removeEventListener("keydown", onKeyDown);
      // Something else may have taken focus on purpose: a dialog that opened a
      // file has the editor focused by now.
      const held = document.activeElement;
      const loose = held === null || held === document.body || dialog.contains(held);
      if (loose && before instanceof HTMLElement && before.isConnected) {
        before.focus({ preventScroll: true });
      }
    };
  }, [panel, before]);
}
