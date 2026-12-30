import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ClearIcon, OverflowIcon, PlusIcon, QuickPromptsIcon, SearchIcon } from "../lib/icons";
import { useMenu } from "../lib/menu";
import { KEYS, readBoolMap, readEnum, writeJson, writeString } from "../lib/persist";
import type { OpenEdit } from "../lib/promptEdit";
import { isFolded, withFold, type Foldable, type Folds } from "../lib/promptFolds";
import {
  duplicateDraft,
  groupOf,
  removePrompt,
  setPaused,
  type QuickPrompt,
  type QuickPromptDraft,
} from "../lib/quickPrompts";
import { filterPrompts } from "../lib/schedulePlan";
import { useNow, usePrompts, useRuns } from "../lib/usePrompts";
import { PromptButton } from "./PromptButton";
import { EMPTY_DRAFT, type ProjectChoice } from "./PromptEditor";
import { PromptEditView } from "./PromptEditView";
import { usePromptFiles } from "./PromptImport";
import { buttonMenu } from "./promptMenu";
import { PromptSection } from "./PromptSection";
import { GROUPINGS, ScheduledPrompts, type Grouping } from "./ScheduledPrompts";

interface QuickPromptsPaneProps {
  /** Put this prompt into the session in front, or a new one when there is none. */
  onRun: (prompt: QuickPrompt) => void;
  /**
   * Where a click will land, for the header hint: the front session's label,
   * or null when a click would have to open a session of its own.
   */
  target: string | null;
  /** Repos a new-session prompt can be pinned to, most recently worked on first. */
  projects: ProjectChoice[];
  /** Whether this rail view is the one showing. */
  visible: boolean;
  /** Open the session a scheduled run went to. */
  onOpenSession: (sessionId: string) => void;
  /** Told when the editor starts, or stops, holding something not saved. */
  onDirtyChange: (dirty: boolean) => void;
  /** Given the way to save the editor from outside, and null when it is closed. */
  onRegisterSave: (save: (() => boolean) | null) => void;
}

/** How often what depends on the time is worked out again: what is due, and when next. */
const CLOCK_MS = 30_000;

const HERE: Foldable = { key: "here", folded: false };
const FRESH: Foldable = { key: "new", folded: false };

/** A new prompt under Scheduled is one that runs on its own. */
const timedDraft = (project: string | null): QuickPromptDraft => ({
  ...EMPTY_DRAFT,
  submit: true,
  newSession: true,
  schedule: "",
  project,
});

function useFolds(): [Folds, (section: Foldable, folded: boolean) => void] {
  const [folds, setFolds] = useState<Folds>(() => readBoolMap(KEYS.prefs.promptFolds));
  const fold = (section: Foldable, folded: boolean) => {
    const next = withFold(folds, section, folded);
    setFolds(next);
    writeJson(KEYS.prefs.promptFolds, next);
  };
  return [folds, fold];
}

/**
 * What the editor is open on, and the way back out of it.
 *
 * Leaving the editor, or the delete question, puts the focus back on the
 * prompt's row, wherever that has gone to meanwhile. Only if the focus was in
 * here: an editor also closes by itself, when its prompt runs, and that must not
 * take the caret out of a chat.
 */
function useEditing() {
  const paneRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<OpenEdit | null>(null);
  /** The prompt whose row gets the focus once it is drawn again. */
  const returnTo = useRef<string | null>(null);
  const goBackTo = (id: string | null) => {
    returnTo.current = paneRef.current?.contains(document.activeElement) ? id : null;
  };
  const close = () => {
    goBackTo(editing?.id ?? null);
    setEditing(null);
  };
  useEffect(() => {
    if (editing !== null || returnTo.current === null) return;
    const row = `[data-prompt="${CSS.escape(returnTo.current)}"] button`;
    returnTo.current = null;
    paneRef.current?.querySelector<HTMLElement>(row)?.focus();
  });
  return { paneRef, editing, open: setEditing, close, goBackTo };
}

function FilterBox({
  query,
  onChange,
  onClose,
}: {
  query: string;
  onChange: (query: string) => void;
  onClose: () => void;
}) {
  return (
    <label
      className="prompt-filter"
      // Taken here for the button as well: past it, Escape stops a running turn.
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <SearchIcon />
      <input
        autoFocus
        placeholder="Name, repo, text or schedule"
        value={query}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
      />
      <button type="button" className="icon-button" onClick={onClose} title="Close the filter (Esc)">
        <ClearIcon />
      </button>
    </label>
  );
}

/** The row asking "delete?", so one stray click on the bin deletes nothing. */
function ConfirmDelete({
  prompt,
  onDelete,
  onCancel,
}: {
  prompt: QuickPrompt;
  onDelete: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="prompt-confirm"
      role="group"
      aria-label={`Delete “${prompt.label}”?`}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onCancel();
      }}
    >
      <span className="prompt-label">Delete “{prompt.label}”?</span>
      <button className="button prompt-danger" onClick={onDelete}>
        Delete
      </button>
      <button className="button" autoFocus onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function NoPrompts({ onNew, onImport }: { onNew: (draft: QuickPromptDraft) => void; onImport: () => void }) {
  return (
    <div className="prompt-empty">
      <p>
        Save a message you keep typing and send it to the session in front with one click, or give it
        a time and it runs on its own.
      </p>
      <button className="button button-primary" onClick={() => onNew(EMPTY_DRAFT)}>
        New prompt
      </button>
      <button className="button" onClick={() => onNew(timedDraft(null))}>
        New scheduled prompt
      </button>
      <button className="button" onClick={onImport}>
        Import…
      </button>
    </div>
  );
}

/**
 * The Prompts rail view: one button per saved message, and all that runs on its
 * own.
 *
 * A click on a button hands the prompt to the session in front, which puts it in
 * its composer (or sends it, for a prompt saved with "Send on click"). A click on
 * a scheduled one opens it: those run themselves. Either is edited in the
 * same place, over the list.
 */
export function QuickPromptsPane({
  onRun,
  target,
  projects,
  visible,
  onOpenSession,
  onDirtyChange,
  onRegisterSave,
}: QuickPromptsPaneProps) {
  const menu = useMenu();
  const now = useNow(CLOCK_MS, visible);
  const [prompts, change] = usePrompts();
  const runs = useRuns();
  const { paneRef, editing, open, close, goBackTo } = useEditing();
  const files = usePromptFiles(prompts, change);
  /** The prompt being asked "delete?" about. */
  const [confirming, setConfirming] = useState<string | null>(null);
  /** What the list is narrowed to. Null while the box for it is closed. */
  const [query, setQuery] = useState<string | null>(null);
  const [folds, fold] = useFolds();
  const [grouping, setGrouping] = useState<Grouping>(() =>
    readEnum(KEYS.prefs.scheduleGrouping, GROUPINGS, "kind"),
  );

  const filtering = query !== null && query.trim() !== "";
  const shown = useMemo(() => filterPrompts(prompts, query ?? "", now), [prompts, query, now]);
  const here = shown.filter((prompt) => groupOf(prompt) === "here");
  const fresh = shown.filter((prompt) => groupOf(prompt) === "new");
  /** Folded, unless a filter is on: what it found must not be behind a heading. */
  const folded = (section: Foldable): boolean => !filtering && isFolded(folds, section);
  const onFold = (section: Foldable) => (filtering ? null : (next: boolean) => fold(section, next));

  const startNew = (initial: QuickPromptDraft) => {
    setConfirming(null);
    // One that the filter does not match would be gone as soon as it was saved.
    setQuery(null);
    open({ id: null, initial });
  };
  const actions = {
    onRun,
    onEdit: (prompt: QuickPrompt) => {
      setConfirming(null);
      open({ id: prompt.id, initial: prompt });
    },
    onDuplicate: (prompt: QuickPrompt) => startNew(duplicateDraft(prompt)),
    onDelete: (prompt: QuickPrompt) => setConfirming(prompt.id),
    onOpenSession,
    onPause: (targets: readonly QuickPrompt[], paused: boolean) =>
      change((current) => setPaused(current, new Set(targets.map((prompt) => prompt.id)), paused)),
  };

  const openPaneMenu = (event: MouseEvent) => {
    const at = event.currentTarget.getBoundingClientRect();
    menu.openMenu({
      items: [
        { label: "New Prompt…", run: () => startNew(EMPTY_DRAFT) },
        { label: "New Scheduled Prompt…", run: () => startNew(timedDraft(null)) },
        "separator",
        { label: "Import Prompts…", run: () => void files.pickImport() },
        { label: "Export Prompts…", disabled: prompts.length === 0, run: () => void files.runExport() },
      ],
      x: at.left,
      y: at.bottom + 2,
    });
  };

  const renderConfirm = (prompt: QuickPrompt) => (
    <ConfirmDelete
      key={prompt.id}
      prompt={prompt}
      onDelete={() => {
        change((current) => removePrompt(current, prompt.id));
        setConfirming(null);
      }}
      onCancel={() => {
        goBackTo(prompt.id);
        setConfirming(null);
      }}
    />
  );

  const renderButton = (prompt: QuickPrompt) =>
    confirming === prompt.id ? (
      renderConfirm(prompt)
    ) : (
      <PromptButton
        key={prompt.id}
        prompt={prompt}
        onRun={onRun}
        onEdit={actions.onEdit}
        onDelete={actions.onDelete}
        onMenu={(event) =>
          menu.openContextMenu(event, buttonMenu(prompt, prompts, change, filtering, actions))
        }
      />
    );

  return (
    <div ref={paneRef} className="sidebar-section prompts" style={{ flex: 1 }}>
      {editing && (
        <PromptEditView
          edit={editing}
          prompts={prompts}
          change={change}
          projects={projects}
          onClose={close}
          onDirtyChange={onDirtyChange}
          onRegisterSave={onRegisterSave}
        />
      )}
      {/* Hidden and not unmounted under the editor, so the list is where it was
          left when it comes back. */}
      <div className="prompt-browse" style={{ display: editing ? "none" : "flex" }}>
        <div className="pane-header">
          <QuickPromptsIcon />
          <span className="pane-title">Prompts</span>
          <div className="actions">
            <button
              className="icon-button"
              aria-pressed={query !== null}
              disabled={prompts.length === 0}
              onClick={() => setQuery(query === null ? "" : null)}
              title="Filter the prompts"
            >
              <SearchIcon />
            </button>
            <button className="icon-button" onClick={() => startNew(EMPTY_DRAFT)} title="New prompt">
              <PlusIcon />
            </button>
            <button className="icon-button" title="More prompt actions" onClick={openPaneMenu}>
              <OverflowIcon />
            </button>
          </div>
        </div>
        {query !== null && (
          <FilterBox query={query} onChange={setQuery} onClose={() => setQuery(null)} />
        )}
        <div className="pane-body">
          {files.view}
          {prompts.length === 0 && !files.importing && (
            <NoPrompts onNew={startNew} onImport={() => void files.pickImport()} />
          )}
          {here.length > 0 && (
            <PromptSection
              title="This session"
              hint={target ?? "none open, starts one"}
              hintTitle={target ? `Pastes into “${target}”` : "No session in front: a click starts one"}
              folded={folded(HERE)}
              onFold={onFold(HERE)}
            >
              <div className="prompt-list">{here.map(renderButton)}</div>
            </PromptSection>
          )}
          {fresh.length > 0 && (
            <PromptSection
              title="New session"
              hint="each opens its own"
              folded={folded(FRESH)}
              onFold={onFold(FRESH)}
            >
              <div className="prompt-list">{fresh.map(renderButton)}</div>
            </PromptSection>
          )}
          {prompts.length > 0 && (
            <ScheduledPrompts
              prompts={shown}
              filtering={filtering}
              grouping={grouping}
              onGrouping={(next) => {
                setGrouping(next);
                writeString(KEYS.prefs.scheduleGrouping, next);
              }}
              now={now}
              runs={runs}
              isFolded={folded}
              onFold={fold}
              confirming={confirming}
              renderConfirm={renderConfirm}
              onNew={(project) => startNew(timedDraft(project))}
              actions={actions}
            />
          )}
          {filtering && shown.length === 0 && (
            <div className="empty-note">No prompt matches “{query.trim()}”.</div>
          )}
        </div>
      </div>
    </div>
  );
}
