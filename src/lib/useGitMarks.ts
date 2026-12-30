import { useEffect, useState } from "react";
import { gitMarks, NO_MARKS, sameMarks, type GitMarks } from "./gitMarks";
import { gitStatus, onTreeChanged } from "./ipc";
import { afterChange, nextPoll, type LastStatus } from "./statusPace";

/**
 * Git's marks for the file tree, kept current while the tree is on screen.
 *
 * A repo git cannot read gets no marks and no message: the tree is as useful
 * without them, and the Source Control pane is where that error is reported.
 */
export function useGitMarks(repo: string, visible: boolean, refreshToken: number): GitMarks {
  const [read, setRead] = useState<{ repo: string; marks: GitMarks }>({ repo, marks: NO_MARKS });

  useEffect(() => {
    if (!visible || !repo) return;
    let disposed = false;
    let running = false;
    let again = false;
    let timer = 0;
    let dueAt = Infinity;
    let last: LastStatus = { endedAt: 0, cost: 0 };

    const schedule = (at: number) => {
      window.clearTimeout(timer);
      dueAt = at;
      timer = window.setTimeout(() => void refresh(), Math.max(0, at - performance.now()));
    };

    const refresh = async () => {
      dueAt = Infinity;
      if (document.visibilityState !== "visible") {
        schedule(nextPoll({ ...last, endedAt: performance.now() }));
        return;
      }
      running = true;
      const startedAt = performance.now();
      const marks = await gitStatus(repo).then(
        (status) => gitMarks(repo, status.files),
        () => NO_MARKS,
      );
      running = false;
      if (disposed) return;
      setRead((held) =>
        held.repo === repo && sameMarks(held.marks, marks) ? held : { repo, marks },
      );
      const endedAt = performance.now();
      last = { endedAt, cost: endedAt - startedAt };
      schedule(nextPoll(last));
      if (again) soon();
      again = false;
    };

    // One at a time: a slow status must not have a second walking behind it.
    const soon = () => {
      if (running) again = true;
      else schedule(afterChange(performance.now(), last, dueAt));
    };
    void refresh();
    window.addEventListener("focus", soon);
    const unlisten = onTreeChanged(soon);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", soon);
      void unlisten.then((stop) => stop());
    };
  }, [repo, visible, refreshToken]);

  // Until a new repo's status lands, the old one's marks are about other files.
  return read.repo === repo ? read.marks : NO_MARKS;
}
