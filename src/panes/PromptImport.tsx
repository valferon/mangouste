/** The Prompts sidebar's import and export: a file in, a look at it, a file out. */

import { useState, type ReactNode } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { createFile, deletePath, readTextFile, writeTextFile } from "../lib/ipc";
import {
  exportPrompts,
  importedMode,
  importPrompts,
  newPromptId,
  parseImport,
  type QuickPrompt,
  type QuickPromptDraft,
} from "../lib/quickPrompts";
import { MAX_TIMED } from "../lib/sessionControl";
import type { ChangePrompts } from "../lib/usePrompts";
import { repoLabel } from "../lib/visitedRepos";
import { MODE_LABELS } from "./PromptEditor";

/** Largest prompts file an import will read. */
const IMPORT_MAX_BYTES = 1024 * 1024;

const FILTERS = [{ name: "Prompts", extensions: ["json"] }];

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Drafts read from a file, waiting for the user to look before they join the list. */
interface PendingImport {
  /** Names this reading of it: another file is another question, box and all. */
  id: number;
  prompts: QuickPromptDraft[];
  /** One-offs left out because their time had passed. */
  expired: number;
}

/** Save `prompts` where the dialog says. What to tell the user, or null when they backed out. */
async function exportToFile(prompts: readonly QuickPrompt[]): Promise<string | null> {
  try {
    const path = await saveDialog({ defaultPath: "mangouste-prompts.json", filters: FILTERS });
    if (!path) return null;
    // `write_text_file` only replaces a file that exists, so make it first;
    // one already there is the overwrite the save dialog asked about.
    const made = await createFile(path).then(
      () => true,
      (error) => {
        if (String(error) !== "already exists") throw error;
        return false;
      },
    );
    try {
      await writeTextFile(path, exportPrompts(prompts));
    } catch (error) {
      // An empty file left where the export should be reads as one that worked.
      if (made) await deletePath(path).catch(() => {});
      throw error;
    }
    return `Exported ${plural(prompts.length, "prompt")}.`;
  } catch (error) {
    return `Export failed: ${String(error)}`;
  }
}

/** Read a prompts file: what is in it, why it cannot be used, or null when backed out of. */
async function readImport(): Promise<Omit<PendingImport, "id"> | { problem: string } | null> {
  try {
    const path = await openDialog({ multiple: false, directory: false, filters: FILTERS });
    if (typeof path !== "string") return null;
    const parsed = parseImport(await readTextFile(path, IMPORT_MAX_BYTES), new Date());
    if (!parsed.ok) return { problem: `Nothing imported: ${parsed.error}.` };
    return { prompts: parsed.prompts, expired: parsed.expired };
  } catch (error) {
    return { problem: `Import failed: ${String(error)}` };
  }
}

/**
 * What an import will add, shown before it does. Timed prompts run on their
 * own once imported, so they are listed with when, and permission modes from
 * the file are dropped unless the box is ticked.
 */
function ImportPreview({
  pending,
  onImport,
  onCancel,
}: {
  pending: PendingImport;
  onImport: (keepModes: boolean) => void;
  onCancel: () => void;
}) {
  const [keepModes, setKeepModes] = useState(false);
  const withMode = pending.prompts.filter((prompt) => prompt.permissionMode);
  return (
    <div className="prompt-import">
      <div className="prompt-import-hint">
        Import {plural(pending.prompts.length, "prompt")}
        {pending.expired > 0 && `, skipping ${plural(pending.expired, "one-off")} already past`}:
      </div>
      <ul className="prompt-import-list">
        {/* The text and where it runs are on screen, not in a tooltip: the
            label is whatever the file says, and says nothing about either. */}
        {pending.prompts.map((prompt, at) => {
          const mode = importedMode(prompt, keepModes);
          return (
            <li key={at}>
              {prompt.label}
              {prompt.schedule && <span className="prompt-meta"> · {prompt.schedule}</span>}
              {prompt.at && <span className="prompt-meta"> · once</span>}
              {prompt.paused && <span className="prompt-meta"> · paused</span>}
              {prompt.submit && <span className="prompt-meta"> · sends</span>}
              <span className="prompt-meta"> · {mode ? MODE_LABELS[mode] : "app mode"}</span>
              {prompt.project && <span className="prompt-meta"> · {repoLabel(prompt.project)}</span>}
              <div className="prompt-import-text" title={prompt.text}>
                {prompt.text}
              </div>
            </li>
          );
        })}
      </ul>
      {pending.prompts.some((prompt) => (prompt.schedule || prompt.at) && !prompt.paused) && (
        <div className="prompt-import-hint">
          Scheduled ones start running as soon as they are imported
          {pending.prompts.some((prompt) => prompt.paused) && ", except those marked paused"}.
        </div>
      )}
      {withMode.length > 0 && (
        <label className="prompt-form-check">
          <input type="checkbox" checked={keepModes} onChange={(event) => setKeepModes(event.target.checked)} />
          Keep their permission modes ({plural(withMode.length, "prompt")})
        </label>
      )}
      <div className="prompt-import-actions">
        <button className="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="button button-primary" onClick={() => onImport(keepModes)}>
          Import
        </button>
      </div>
    </div>
  );
}

export interface PromptFiles {
  pickImport: () => Promise<void>;
  runExport: () => Promise<void>;
  /** A file is on screen, waiting for an answer. */
  importing: boolean;
  /** The file being looked at, and what the last one came to. Drawn over the list. */
  view: ReactNode;
}

/** Import and export for the pane: the two commands, and what they put on screen. */
export function usePromptFiles(prompts: readonly QuickPrompt[], change: ChangePrompts): PromptFiles {
  const [pending, setPending] = useState<PendingImport | null>(null);
  /** The last import or export that went wrong, or what it did. */
  const [notice, setNotice] = useState<string | null>(null);

  const runExport = async () => {
    const said = await exportToFile(prompts);
    if (said !== null) setNotice(said);
  };

  const pickImport = async () => {
    const read = await readImport();
    if (read === null) return;
    if ("problem" in read) {
      setNotice(read.problem);
      return;
    }
    setNotice(null);
    setPending((current) => ({ ...read, id: (current?.id ?? 0) + 1 }));
  };

  const finishImport = (file: PendingImport, keepModes: boolean) => {
    let added = 0;
    change((current) => {
      const next = importPrompts(current, file.prompts, keepModes, newPromptId, MAX_TIMED);
      added = next.length - current.length;
      return next;
    });
    const capped = file.prompts.length - added;
    setNotice(
      `Imported ${plural(added, "prompt")}` +
        (capped > 0 ? `; ${plural(capped, "timed one")} left out, ${MAX_TIMED} is the most held.` : "."),
    );
    setPending(null);
  };

  const view = (
    <>
      {notice && (
        <button type="button" className="prompt-notice" onClick={() => setNotice(null)} title="Dismiss">
          {notice}
        </button>
      )}
      {pending && (
        <ImportPreview
          key={pending.id}
          pending={pending}
          onImport={(keepModes) => finishImport(pending, keepModes)}
          onCancel={() => setPending(null)}
        />
      )}
    </>
  );
  return { pickImport, runExport, importing: pending !== null, view };
}
