/**
 * Window and zoom actions, behind the capability calls that back them.
 *
 * All of these are refused unless `src-tauri/capabilities/default.json` grants
 * them, and a refusal arrives as a rejected promise — so every one swallows its
 * error: a menu item that cannot maximise the window must not take the app down
 * with it.
 */

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { KEYS, readNumber, writeString } from "./persist";

const ZOOM_KEY = KEYS.prefs.zoom;

/**
 * The zoom ladder, as in a browser.
 *
 * Discrete steps rather than a multiplier: repeated ×1.1 lands on factors that
 * put the monospace grid on half pixels, and the terminal canvas shows it.
 */
const ZOOM_STEPS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export const DEFAULT_ZOOM = 1;

/** Remembered zoom, clamped to the ladder so a hand-edited value cannot stick. */
export function loadZoom(): number {
  const stored = readNumber(ZOOM_KEY, DEFAULT_ZOOM);
  return stored > 0 ? nearestZoom(stored) : DEFAULT_ZOOM;
}

function nearestZoom(factor: number): number {
  return ZOOM_STEPS.reduce((best, step) =>
    Math.abs(step - factor) < Math.abs(best - factor) ? step : best,
  );
}

/** One rung up or down from `factor`, stopping at the ends of the ladder. */
export function stepZoom(factor: number, direction: 1 | -1): number {
  const at = ZOOM_STEPS.indexOf(nearestZoom(factor));
  return ZOOM_STEPS[Math.min(Math.max(at + direction, 0), ZOOM_STEPS.length - 1)];
}

export async function applyZoom(factor: number): Promise<void> {
  writeString(ZOOM_KEY, String(factor));
  try {
    await getCurrentWebview().setZoom(factor);
  } catch {
    // No zoom capability, or a platform that will not scale the webview.
  }
}

export async function toggleFullScreen(): Promise<void> {
  try {
    const window = getCurrentWindow();
    await window.setFullscreen(!(await window.isFullscreen()));
  } catch {
    // Nothing to do: the window keeps whatever state it had.
  }
}

/**
 * Close the window, which ends every `claude` it owns.
 *
 * The Rust side kills the children on `RunEvent::Exit`, so this is the same
 * path as the window manager's close button — not a shortcut around it.
 */
export async function closeWindow(): Promise<void> {
  try {
    await getCurrentWindow().close();
  } catch {
    /* ignored */
  }
}

/** sessionStorage flag: this webview has a close listener registered in Rust. */
const GUARD_UP = "mangouste.closeGuardUp";

/**
 * Whether the page before a reload left its close listener behind.
 *
 * Rust keeps listeners across a reload and the page does not, so it would go on
 * refusing the close for a handler that is gone. Nothing here can take that one
 * off, but any live listener can finish the close: a page that finds the flag
 * keeps the guard up for its whole run, dirty or not.
 */
export const CLOSE_GUARD_LEFT_OVER = ((): boolean => {
  try {
    return sessionStorage.getItem(GUARD_UP) !== null;
  } catch {
    return false;
  }
})();

function markGuard(up: boolean): void {
  try {
    if (up) sessionStorage.setItem(GUARD_UP, "1");
    else if (!CLOSE_GUARD_LEFT_OVER) sessionStorage.removeItem(GUARD_UP);
  } catch {
    // Costs the recovery after a reload, not the guard.
  }
}

/** Takes the close listener off again, while there is one. */
let releaseClose: (() => Promise<void>) | null = null;

/**
 * Ask `hold` before this window closes, by any way of closing it. Returns the
 * function that stops asking.
 *
 * Meant to be up only while there is something to ask about. With a listener in place
 * Tauri refuses the native close and waits for this side to finish it, so a
 * webview that has hung could not be closed at all. With none, it closes as if
 * this were not here.
 *
 * `hold` answers whether the window is to stay. One that throws has nothing on
 * screen to answer, and the window closes.
 */
export function guardClose(hold: () => boolean): () => void {
  markGuard(true);
  const listening = getCurrentWindow().onCloseRequested(async (event) => {
    // Always, so that every way out goes through `forceCloseWindow`: the
    // wrapper's own `destroy()` has nothing behind it when it is refused.
    event.preventDefault();
    let held = false;
    try {
      held = hold();
    } catch (error) {
      console.error("close prompt failed", error);
    }
    if (!held) await forceCloseWindow();
  });
  // A listener that never registered leaves the native close in charge.
  listening.catch((error: unknown) => console.warn("close guard unavailable", error));
  const release = async () => {
    if (releaseClose === release) releaseClose = null;
    await listening.then((stop) => stop()).catch(() => {});
    // Unless another guard went up while this one was coming off.
    if (releaseClose === null) markGuard(false);
  };
  releaseClose = release;
  return () => void release();
}

/**
 * Close this window without asking.
 *
 * `destroy` skips the close request. If it is refused, the listener comes off
 * and a plain close goes through natively, so no answer to the prompt can leave
 * a window that will not close.
 */
export async function forceCloseWindow(): Promise<void> {
  try {
    await getCurrentWindow().destroy();
  } catch (error) {
    console.error("window destroy refused", error);
    await releaseClose?.();
    await closeWindow();
  }
}
