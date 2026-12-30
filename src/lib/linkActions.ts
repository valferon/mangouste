/**
 * What a chat's file links do, in an object that outlives App's callbacks.
 *
 * App's openers belong to the active repo, so a repo switch replaces all of
 * them. Links that held an opener directly were rebuilt with it, and with them
 * every message in every mounted pane, the hidden ones included: a visible
 * hitch on each cross-repo click. An opener is only ever called on a click, so
 * it is looked up then, and the actions change only with what a path resolves
 * against.
 */

import { resolvePath } from "./paths";

/** App's openers, all given absolute paths. */
export interface LinkOpeners {
  openAbsolute: (path: string) => void;
  /** Opens at a line. `openAbsolute` stands in when absent. */
  openFileAt?: (path: string, line: number | null, column: number | null) => void;
  revealDir?: (path: string) => void;
}

/** `latest` is a ref: read at the click, never when the actions are built. */
export function createLinkActions(cwd: string, home: string, latest: { readonly current: LinkOpeners }) {
  return {
    resolve: (raw: string) => resolvePath(cwd, raw, home),
    openFile: (path: string, line: number | null, column: number | null) => {
      const { openFileAt, openAbsolute } = latest.current;
      if (openFileAt) openFileAt(path, line, column);
      else openAbsolute(path);
    },
    revealDir: (path: string) => latest.current.revealDir?.(path),
  };
}
