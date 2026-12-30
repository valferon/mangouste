import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { blameGutter, showBlame } from "../editor/blameGutter";
import { slots } from "../editor/setup";
import { blameShown, blameVersion, isUncommitted, setBlameShown, subscribeBlame } from "../lib/blame";
import { copyText } from "../lib/editing";
import { gitBlame, gitShow } from "../lib/ipc";
import { useMenu, type MenuEntry } from "../lib/menu";
import { parentDir } from "../lib/paths";
import type { BlameCommit } from "../lib/types";

interface BlameOptions {
  /** The editor on screen, or null while there is none. */
  view: EditorView | null;
  /** The text in the file on disk, which is what git reads. */
  savedDocRef: RefObject<Text>;
  path: string;
  /** The mtime of the bytes in the buffer, or null while there are none. */
  savedAt: number | null;
  /** Opens a commit's patch. Without it the column still names the commits. */
  onShowDiff?: (title: string, patch: string) => void;
}

interface Blame {
  blameOn: boolean;
  /** Git's own words, or null while the column is off or has its answer. */
  blameError: string | null;
}

/** The blame column of one editor: when it is read, and what its rows do. */
export function useBlame({ view, savedDocRef, path, savedAt, onShowDiff }: BlameOptions): Blame {
  const menu = useMenu();
  // The switch is shared by every mounted editor. The version is the snapshot
  // and the value is read alongside it, as in `editorFacts`.
  useSyncExternalStore(subscribeBlame, blameVersion, blameVersion);
  const blameOn = blameShown();
  const [blameError, setBlameError] = useState<string | null>(null);

  /** Open what else a blamed commit touched, in a diff tab. */
  const openBlameCommit = useCallback(
    (commit: BlameCommit) => {
      if (!onShowDiff || isUncommitted(commit.sha)) return;
      void gitShow(parentDir(path), commit.sha)
        .then((patch) => onShowDiff(`${commit.shortSha} ${commit.summary}`, patch))
        .catch((e) => setBlameError(String(e)));
    },
    [onShowDiff, path],
  );

  const blameMenu = useCallback(
    (commit: BlameCommit): MenuEntry[] => {
      const uncommitted = isUncommitted(commit.sha);
      return [
        { header: uncommitted ? "Not committed yet" : `${commit.shortSha} ${commit.summary}` },
        !uncommitted && {
          label: "View Commit Changes",
          disabled: !onShowDiff,
          run: () => openBlameCommit(commit),
        },
        !uncommitted && "separator",
        !uncommitted && { label: "Copy Commit Hash", run: () => void copyText(commit.sha) },
        !uncommitted && { label: "Copy Short Hash", run: () => void copyText(commit.shortSha) },
        !uncommitted && { label: "Copy Summary", run: () => void copyText(commit.summary) },
        !uncommitted && {
          label: "Copy Author",
          run: () => void copyText(`${commit.author} <${commit.authorEmail}>`),
        },
        "separator",
        { label: "Hide Blame", run: () => setBlameShown(false) },
      ];
    },
    [onShowDiff, openBlameCommit],
  );

  /** What the gutter's own listeners call, always the latest of each. */
  const handlers = useRef({ openBlameCommit, blameMenu, menu });
  useEffect(() => {
    handlers.current = { openBlameCommit, blameMenu, menu };
  }, [openBlameCommit, blameMenu, menu]);

  /*
   * Read blame while the column is showing, and re-read it after every write.
   *
   * Keyed on the saved file's mtime, which is what a save and a reload both
   * move: `git blame` describes the file on disk, so the answer is only stale
   * once those bytes change. An unsaved line has no name until then.
   */
  useEffect(() => {
    if (!view) return;
    if (!blameOn || savedAt === null) {
      view.dispatch({ effects: slots.blame.reconfigure([]) });
      setBlameError(null);
      return;
    }
    let cancelled = false;
    const doc = savedDocRef.current;
    void gitBlame(path)
      .then((blame) => {
        // Names are laid against the lines blame counted. With other bytes on
        // disk since, those are not these; their own read is on its way.
        if (cancelled || savedDocRef.current !== doc) return;
        view.dispatch({
          effects: slots.blame.reconfigure(
            blameGutter({
              onOpen: (commit) => handlers.current.openBlameCommit(commit),
              onMenu: (event, commit) =>
                handlers.current.menu.openContextMenu(event, handlers.current.blameMenu(commit)),
            }),
          ),
        });
        showBlame(view, blame, doc);
        setBlameError(null);
      })
      .catch((e) => {
        // Not a repo, an untracked file, no git at all. git's own words, in the
        // bar rather than over the file: none of them stops you editing it.
        if (cancelled) return;
        view.dispatch({ effects: slots.blame.reconfigure([]) });
        setBlameError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [blameOn, path, savedAt, savedDocRef, view]);

  return { blameOn, blameError: blameOn ? blameError : null };
}
