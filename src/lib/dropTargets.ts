/**
 * Where a file dropped from the desktop goes.
 *
 * The OS drop arrives as one Tauri event for the whole window, carrying paths
 * and a position, not as a DOM drop on an element: with `dragDropEnabled` the
 * webview never sees the files. So panes that take drops register here under
 * an id, mark their root with `data-drop-target="<id>"`, and the one window
 * listener hit-tests the position and hands the paths to whichever pane is
 * under the pointer. The same registry tells the pane when a drag is over it,
 * so it can draw the drop outline.
 *
 * The registry is pure; `listenForOsDrops` is the DOM and Tauri half.
 */

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { loadZoom } from "./viewport";

export interface DropTarget {
  /**
   * What was dropped on this target: absolute paths as the OS gave them, and
   * any web links beside them. `splitDrop` tells the two apart.
   */
  drop: (paths: string[]) => void;
  /** A drag with something to take entered (true) or left (false) this target. */
  hover: (over: boolean) => void;
}

export const DROP_ATTR = "data-drop-target";

/**
 * The DOM drag type an Explorer row carries its path in.
 *
 * Its own type, beside the `text/plain` the tree has always set, so a chat can
 * tell a file from a dragged tab (whose `text/plain` is a tab id) during
 * `dragover`, when only the types and not the data can be read.
 */
export const PATH_MIME = "application/x-mangouste-path";

export interface DropRegistry {
  register: (id: string, target: DropTarget) => () => void;
  /** Move the hover to `id` (null: none), telling the old and new targets. */
  hoverOn: (id: string | null) => void;
  /** Deliver a drop to `id`, clearing the hover. False when nobody took it. */
  dropOn: (id: string | null, paths: string[]) => boolean;
}

export function createDropRegistry(): DropRegistry {
  const targets = new Map<string, DropTarget>();
  let hovered: string | null = null;

  const hoverOn = (id: string | null) => {
    const next = id !== null && targets.has(id) ? id : null;
    if (next === hovered) return;
    if (hovered !== null) targets.get(hovered)?.hover(false);
    hovered = next;
    if (next !== null) targets.get(next)?.hover(true);
  };

  return {
    register(id, target) {
      targets.set(id, target);
      return () => {
        if (targets.get(id) !== target) return;
        if (hovered === id) hovered = null;
        targets.delete(id);
      };
    },
    hoverOn,
    dropOn(id, paths) {
      hoverOn(null);
      const target = id === null ? undefined : targets.get(id);
      if (!target || paths.length === 0) return false;
      target.drop(paths);
      return true;
    },
  };
}

export const dropRegistry = createDropRegistry();

/** From the root, a drive letter (`C:\`) or a share (`\\host`). */
const ABSOLUTE_PATH = /^(?:\/|[a-z]:[\\/]|\\\\)/i;
const WEB_LINK = /^https?:\/\//i;

/**
 * The files and the web links in a drop's `paths`.
 *
 * Not only files, whatever the name says: on Linux wry passes every
 * `text/uri-list` entry along and only strips a `file://`, so a link dragged
 * out of a browser arrives as a "path". Anything that is neither is left out.
 */
export function splitDrop(paths: readonly string[]): { files: string[]; links: string[] } {
  return {
    files: paths.filter((path) => ABSOLUTE_PATH.test(path)),
    links: paths.filter((path) => WEB_LINK.test(path)),
  };
}

/** What a target can use of a drop, in the order `splitDrop` gives it. */
function usable(paths: readonly string[]): string[] {
  const { files, links } = splitDrop(paths);
  return [...files, ...links];
}

/**
 * The point the OS reported, in the page's CSS pixels.
 *
 * The payload's type says physical pixels, but it is not: wry 0.55 hands over
 * the toolkit's own coordinates (GTK widget pixels, AppKit points), which are
 * logical, and Tauri 2.11 passes them on unscaled. So a HiDPI screen needs no
 * correction, and dividing by `devicePixelRatio` would halve the point at 2x.
 * What remains is the webview zoom, which makes a CSS pixel bigger than a
 * logical one.
 */
export function toPagePoint(x: number, y: number, zoom: number): { x: number; y: number } {
  const factor = zoom > 0 ? zoom : 1;
  return { x: x / factor, y: y / factor };
}

/** The drop target under a point the OS reported. */
export function dropTargetAt(x: number, y: number, zoom: number): string | null {
  const point = toPagePoint(x, y, zoom);
  const element = document.elementFromPoint(point.x, point.y);
  return element?.closest(`[${DROP_ATTR}]`)?.getAttribute(DROP_ATTR) ?? null;
}

/**
 * Route the window's OS file drops to the registered targets.
 *
 * A drag with neither a file nor a web link in it (text dragged out of another
 * app, or one of the window's own HTML drags if the platform reports it) is
 * nothing a target can take and draws no outline. Links count because wry keeps
 * the drop from the webview either way: nobody else would put them anywhere.
 */
export async function listenForOsDrops(registry: DropRegistry = dropRegistry): Promise<() => void> {
  let carrying = false;
  let zoom = 1;
  // `over` arrives with every pointer move, and a hit test can force a layout;
  // one per frame is all the outline needs.
  let pending: { x: number; y: number } | null = null;
  let frame = 0;
  const cancelFrame = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
  };
  const unlisten = await getCurrentWebview().onDragDropEvent(({ payload }) => {
    switch (payload.type) {
      case "enter":
        carrying = usable(payload.paths).length > 0;
        // Read once per drag: the zoom cannot change while the button is held.
        zoom = loadZoom();
        registry.hoverOn(carrying ? dropTargetAt(payload.position.x, payload.position.y, zoom) : null);
        return;
      case "over":
        if (!carrying) return;
        pending = { x: payload.position.x, y: payload.position.y };
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (carrying && pending) registry.hoverOn(dropTargetAt(pending.x, pending.y, zoom));
          pending = null;
        });
        return;
      case "drop":
        cancelFrame();
        carrying = false;
        registry.dropOn(
          dropTargetAt(payload.position.x, payload.position.y, zoom),
          usable(payload.paths),
        );
        return;
      default:
        cancelFrame();
        carrying = false;
        registry.hoverOn(null);
    }
  });
  return () => {
    cancelFrame();
    unlisten();
  };
}
