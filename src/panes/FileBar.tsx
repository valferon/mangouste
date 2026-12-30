import type { ReactNode } from "react";
import { fileGlyph } from "../lib/fileIcons";
import { BlameIcon, FormatIcon, OverflowIcon, PreviewIcon } from "../lib/icons";
import { CHORD } from "../lib/keybindings";
import { useMenu, type MenuEntry } from "../lib/menu";
import { baseName } from "../lib/paths";

/**
 * What the bar has to say, which is the tail of whatever was last done to the
 * buffer. One state rather than one per action: only the most recent of
 * "saved", "formatted" and "refused" is ever worth showing.
 */
export type EditorNote =
  | { kind: "clean" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "formatting" }
  | { kind: "formatted"; formatter: string; changed: boolean }
  | { kind: "error"; message: string }
  | { kind: "stale" };

/**
 * The folders above the file, from the repo down.
 *
 * Outside the repo (a config file opened from a link) the whole path is shown:
 * where it is happens to be the interesting part there.
 */
export function crumbsOf(path: string, root: string | undefined): string[] {
  const inside = root !== undefined && root !== "" && path.startsWith(`${root}/`);
  const shown = inside ? path.slice(root.length + 1) : path;
  return shown.split("/").filter((part) => part !== "").slice(0, -1);
}

function noteText(note: EditorNote, dirty: boolean): ReactNode {
  switch (note.kind) {
    case "saving":
      return "Saving…";
    case "saved":
      return dirty ? null : "Saved";
    case "formatting":
      return "Formatting…";
    case "formatted":
      return note.changed
        ? `Formatted with ${note.formatter}`
        : `Already formatted (${note.formatter})`;
    case "error":
      return note.message;
    default:
      return null;
  }
}

interface FileBarProps {
  path: string;
  root?: string;
  dirty: boolean;
  note: EditorNote;
  blameError: string | null;
  blameOn: boolean;
  onBlame: () => void;
  /** Null when the file has nothing to be previewed as. */
  previewing: boolean | null;
  onPreview: () => void;
  busy: boolean;
  onSave: () => void;
  onFormat: () => void;
  menu: () => MenuEntry[];
}

/** The line over the text: where the file is, and what can be done to it. */
export function FileBar({
  path,
  root,
  dirty,
  note,
  blameError,
  blameOn,
  onBlame,
  previewing,
  onPreview,
  busy,
  onSave,
  onFormat,
  menu,
}: FileBarProps) {
  const menus = useMenu();
  const said = noteText(note, dirty);
  const { Icon, tone } = fileGlyph(baseName(path));
  return (
    <div className="editor-bar">
      <span className="editor-crumbs" title={path}>
        {crumbsOf(path, root).map((part, index) => (
          <span className="editor-crumb" key={index}>
            {part}
          </span>
        ))}
        <span className="editor-crumb editor-crumb-file">
          <span className="tree-glyph" data-tone={tone}>
            <Icon />
          </span>
          {baseName(path)}
        </span>
      </span>
      {said !== null && (
        <span
          className="editor-note"
          data-tone={note.kind === "error" ? "error" : undefined}
          title={typeof said === "string" ? said : undefined}
        >
          {said}
        </span>
      )}
      {/* git's own refusal, kept short in the bar and whole in the hover: an
          untracked file has no history, and that is not an editing error. */}
      {blameError !== null && (
        <span className="editor-note" title={blameError}>
          {blameError}
        </span>
      )}
      <div className="actions">
        {dirty && (
          <button className="button button-primary" onClick={onSave} disabled={busy} title={CHORD.save}>
            Save
          </button>
        )}
        {previewing !== null && (
          <button
            className="toggle-button icon-button"
            data-active={previewing}
            onClick={onPreview}
            title={previewing ? "Show the source, to edit it" : "Show it rendered"}
          >
            <PreviewIcon />
          </button>
        )}
        <button
          className="toggle-button icon-button"
          data-active={blameOn}
          onClick={onBlame}
          title="Who last touched each line, from git blame"
        >
          <BlameIcon />
        </button>
        <button
          className="toggle-button icon-button"
          onClick={onFormat}
          disabled={busy}
          title={`Reformat with the repo's own formatter (${CHORD.format})`}
        >
          <FormatIcon />
        </button>
        <button
          className="toggle-button icon-button"
          title="More"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            menus.openMenu({ items: menu(), x: box.left, y: box.bottom + 2 });
          }}
        >
          <OverflowIcon />
        </button>
      </div>
    </div>
  );
}
