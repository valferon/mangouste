import { useCallback, useEffect, useState } from "react";
import { ChevronRightIcon } from "../lib/icons";
import { saveEdit, type OpenEdit } from "../lib/promptEdit";
import {
  isTimed,
  newPromptId,
  readPrompts,
  type QuickPrompt,
  type QuickPromptDraft,
} from "../lib/quickPrompts";
import type { ChangePrompts } from "../lib/usePrompts";
import { PromptEditor, type ProjectChoice } from "./PromptEditor";

function titleOf({ id, initial }: OpenEdit, gone: boolean): string {
  if (gone) return "No longer on the list";
  if (id !== null) return "Edit prompt";
  return isTimed(initial) ? "New scheduled prompt" : "New prompt";
}

/**
 * One prompt, in place of the list it came from.
 *
 * In place of it and not inside it: a row moves when its schedule changes,
 * leaves when a one-off has gone, and folds away with its section, and an editor drawn
 * in the row would go with it, unsaved text and all. It also gets the whole
 * height of the sidebar for the words, which a card between two rows never had.
 */
export function PromptEditView({
  edit,
  prompts,
  change,
  projects,
  onClose,
  onDirtyChange,
  onRegisterSave,
}: {
  edit: OpenEdit;
  prompts: readonly QuickPrompt[];
  change: ChangePrompts;
  projects: ProjectChoice[];
  onClose: () => void;
  /** Told when this starts, or stops, holding something not saved. */
  onDirtyChange: (dirty: boolean) => void;
  /** Given the way to save this from outside, and null once it is closed. */
  onRegisterSave: (save: (() => boolean) | null) => void;
}) {
  const [dirty, setDirty] = useState(false);
  /** Leaving was asked for with changes in it. */
  const [blocked, setBlocked] = useState(false);
  const saved = prompts.find((prompt) => prompt.id === edit.id);

  // Ran, or was deleted from somewhere else: nothing left to edit. With changes
  // in it the editor stays, and saving puts it back on the list as a new one. One
  // that ran needs a new time first: see `draftProblem`.
  const gone = edit.id !== null && saved === undefined;
  useEffect(() => {
    if (gone && !dirty) onClose();
  }, [gone, dirty, onClose]);

  const onDirty = useCallback((next: boolean) => {
    setDirty(next);
    if (!next) setBlocked(false);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    onDirtyChange(true);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  // One key, or one click on an arrow, is too easy on a prompt it took a while
  // to write. Cancel says what it does.
  const leave = () => (dirty ? setBlocked(true) : onClose());

  const save = (draft: QuickPromptDraft): boolean => {
    const next = saveEdit(readPrompts(), edit, draft, new Date(), newPromptId());
    if (next === null) return false;
    change(() => next);
    onClose();
    return true;
  };

  return (
    // Escape is taken here for the whole view, the arrow and the gaps included.
    // One that got past it would reach the chat, where it stops the running turn.
    <div
      className="prompt-edit"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        leave();
      }}
    >
      <div className="pane-header prompt-edit-head">
        <button className="icon-button prompt-back" onClick={leave} title="Back to the prompts (Esc)">
          <ChevronRightIcon />
        </button>
        <span className="pane-title">{titleOf(edit, gone)}</span>
      </div>
      {blocked && (
        <div className="prompt-edit-blocked" role="status">
          Not saved yet. Save it, or Cancel to drop the changes.
        </div>
      )}
      <PromptEditor
        promptId={edit.id ?? undefined}
        initial={edit.initial}
        projects={projects}
        paused={saved?.paused}
        gone={gone}
        onSave={save}
        onCancel={onClose}
        onDirty={onDirty}
        onRegisterSave={onRegisterSave}
      />
    </div>
  );
}
