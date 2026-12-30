import type { MouseEvent } from "react";
import { PasteIcon, PencilIcon, SendIcon, TrashIcon } from "../lib/icons";
import type { QuickPrompt } from "../lib/quickPrompts";
import { projectName } from "./PromptEditor";

/** One saved message: a click hands it to a session. */
export function PromptButton({
  prompt,
  onRun,
  onEdit,
  onDelete,
  onMenu,
}: {
  prompt: QuickPrompt;
  onRun: (prompt: QuickPrompt) => void;
  onEdit: (prompt: QuickPrompt) => void;
  /** Ask first: the row turns into the question. */
  onDelete: (prompt: QuickPrompt) => void;
  onMenu: (event: MouseEvent, prompt: QuickPrompt) => void;
}) {
  const Glyph = prompt.submit ? SendIcon : PasteIcon;
  const where = prompt.newSession ? projectName(prompt.project) : null;
  return (
    <div
      className="prompt-button"
      data-prompt={prompt.id}
      data-submit={prompt.submit}
      onContextMenu={(event) => onMenu(event, prompt)}
    >
      <button
        type="button"
        className="prompt-run"
        onClick={() => onRun(prompt)}
        title={`${prompt.submit ? "Sends" : "Pastes, doesn't send"}${
          where === null ? "" : `, in a new session in ${where}`
        }:\n${prompt.text}`}
      >
        <Glyph className="prompt-glyph" />
        <span className="prompt-label">{prompt.label}</span>
        {where !== null && <span className="prompt-meta">{where}</span>}
      </button>
      <span className="prompt-actions">
        <button className="icon-button" onClick={() => onEdit(prompt)} title="Edit">
          <PencilIcon />
        </button>
        <button className="icon-button" onClick={() => onDelete(prompt)} title="Delete">
          <TrashIcon />
        </button>
      </span>
    </div>
  );
}
