import { PROMPT_DRAFT, unsavedName } from "../lib/closeGuard";
import { fileGlyph } from "../lib/fileIcons";
import { QuickPromptsIcon } from "../lib/icons";
import { parentDir, relativePath } from "../lib/paths";

function UnsavedDraft() {
  return (
    <div className="unsaved-file">
      <span className="tree-glyph">
        <QuickPromptsIcon />
      </span>
      <span>{unsavedName(PROMPT_DRAFT)}</span>
      <span className="unsaved-dir">in the Prompts sidebar</span>
    </div>
  );
}

/** What the list below it adds up to. A prompt is not a file, so it is not counted as one. */
function summary(paths: readonly string[]): string {
  const drafts = paths.filter((path) => path === PROMPT_DRAFT).length;
  const files = paths.length - drafts;
  if (files === 0) return "This prompt has changes that are not saved.";
  if (drafts > 0) return "These have changes that are not saved.";
  return `${files === 1 ? "This file has" : `These ${files} files have`} edits that are not on disk.`;
}

/** The files a close is about to lose, in the dialog that asks about them. */
export function UnsavedFiles({ paths, root }: { paths: readonly string[]; root: string }) {
  return (
    <div className="unsaved-files">
      <p>{summary(paths)}</p>
      {paths.map((path) => {
        if (path === PROMPT_DRAFT) return <UnsavedDraft key={path} />;
        const { Icon, tone } = fileGlyph(unsavedName(path));
        return (
          <div key={path} className="unsaved-file" title={path}>
            <span className="tree-glyph" data-tone={tone}>
              <Icon />
            </span>
            <span>{unsavedName(path)}</span>
            <span className="unsaved-dir">{parentDir(relativePath(root, path))}</span>
          </div>
        );
      })}
    </div>
  );
}
