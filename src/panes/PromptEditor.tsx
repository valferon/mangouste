/** The editor for one saved prompt: what it says, where it goes and when. */

import { useEffect, useRef, useState } from "react";
import { formatRun, nextRun, parseCron } from "../lib/cron";
import { describeCron } from "../lib/cronText";
import { jsonEqual } from "../lib/jsonEqual";
import { draftProblem } from "../lib/promptEdit";
import {
  deriveLabel,
  holdPrompt,
  isTimed,
  joinLocal,
  localDay,
  onceShortcuts,
  parseClock,
  PROMPT_MODES,
  releasePrompt,
  splitLocal,
  type PromptMode,
  type QuickPromptDraft,
} from "../lib/quickPrompts";
import { repoLabel } from "../lib/visitedRepos";

export interface ProjectChoice {
  path: string;
  label: string;
}

export const EMPTY_DRAFT: QuickPromptDraft = {
  label: "",
  text: "",
  submit: false,
  newSession: false,
  project: null,
  schedule: null,
  at: null,
  session: null,
  origin: null,
};

/** What a schedule means and when it next runs, or why it does not. */
function nextCaption(schedule: string, now: Date): string {
  const parsed = parseCron(schedule);
  if (!parsed.ok) return parsed.error;
  const next = nextRun(parsed.cron, now);
  const caption = next ? `next ${formatRun(next, now)}` : "never fires";
  // The words are the check on what was typed: "0 9 * * 5" is easy to mean as
  // five days a week. Left out when they would only repeat the expression.
  const words = describeCron(schedule);
  return words === schedule.trim() ? caption : `${words} · ${caption}`;
}

/** What a new-session prompt's project reads as, on its row and in the picker. */
export const projectName = (project: string | null): string =>
  project ? repoLabel(project) : "active repo";

/** Where a prompt goes, as the editor's first choice. Timed implies a new session. */
type Where = "here" | "new" | "timed";

/** Schedules most prompts want, one click from the cron field. */
const CRON_PRESETS: ReadonlyArray<readonly [label: string, cron: string]> = [
  ["Weekdays 9:00", "0 9 * * 1-5"],
  ["Daily 9:00", "0 9 * * *"],
  ["Mondays 9:00", "0 9 * * 1"],
  ["Hourly", "0 * * * *"],
];

export const MODE_LABELS: Record<PromptMode, string> = {
  default: "default",
  acceptEdits: "edits",
  plan: "plan",
  bypassPermissions: "bypass",
};

/**
 * A one-off's day and time, as a calendar and a typed time.
 *
 * Not one `datetime-local`: WebKitGTK draws that as a calendar popup with no
 * clock, and its time segments hold nothing until the day is complete, so the
 * time was all but impossible to set. The halves keep their own text here, and
 * `at` only gets a value once both make sense. Picking a day with no time yet
 * fills in 9:00, and typing a time with no day assumes today.
 */
function OnceField({ at, onChange }: { at: string | null; onChange: (at: string) => void }) {
  const [day, setDay] = useState(() => splitLocal(at).day);
  const [clock, setClock] = useState(() => splitLocal(at).clock);
  // A shortcut writes `at` from outside; the two boxes follow it.
  const lastSent = useRef(at);
  useEffect(() => {
    if (at === lastSent.current) return;
    lastSent.current = at;
    const parts = splitLocal(at);
    if (parts.day) {
      setDay(parts.day);
      setClock(parts.clock);
    }
  }, [at]);
  const commit = (nextDay: string, nextClock: string) => {
    setDay(nextDay);
    setClock(nextClock);
    const iso = joinLocal(nextDay, nextClock) ?? "";
    lastSent.current = iso;
    onChange(iso);
  };
  const clockBad = clock.trim() !== "" && parseClock(clock) === null;
  return (
    <>
      <div className="prompt-form-once">
        <input
          type="date"
          className="prompt-form-input"
          value={day}
          onChange={(event) => {
            const next = event.target.value;
            commit(next, next && clock.trim() === "" ? "09:00" : clock);
          }}
          title="Day"
        />
        <input
          className="prompt-form-input prompt-form-mono prompt-form-clock"
          placeholder="09:00"
          value={clock}
          data-error={clockBad}
          onChange={(event) => {
            const next = event.target.value;
            commit(day === "" && parseClock(next) ? localDay(new Date()) : day, next);
          }}
          spellCheck={false}
          title="Time, 24h: 9, 930, 9:30 or 21:05"
        />
      </div>
      <div className="prompt-form-chips">
        {onceShortcuts(new Date()).map(([label, iso]) => (
          <button
            key={label}
            type="button"
            className="prompt-form-chip"
            onClick={() => {
              const parts = splitLocal(iso);
              commit(parts.day, parts.clock);
            }}
            title={new Date(iso).toLocaleString()}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

/** A row of mutually exclusive buttons; `danger` tints one choice red when picked. */
function Segmented<T extends string>({
  value,
  options,
  onChange,
  danger,
}: {
  value: T;
  options: ReadonlyArray<readonly [value: T, label: string, title?: string]>;
  onChange: (value: T) => void;
  danger?: T;
}) {
  return (
    <div className="segmented prompt-form-segmented" role="radiogroup">
      {options.map(([option, label, title]) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={value === option}
          data-active={value === option}
          data-danger={option === danger}
          title={title}
          onClick={() => onChange(option)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** One labelled line of the editor's field grid. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="prompt-form-label">{label}</span>
      <div className="prompt-form-value">{children}</div>
    </>
  );
}

/**
 * The editor for one prompt, used both to add and to edit.
 *
 * The label as its title, the text as its body, then one labelled row per
 * choice, each shown only when it means something for the choices above it.
 * Ctrl+Enter saves, as it does in the commit box, so a prompt can be written
 * without reaching for the mouse. Escape is the view's: see `PromptEditView`.
 *
 * A save from outside (closing the window) has no button to grey out, so one
 * that cannot go through says why in the footer.
 */
export function PromptEditor({
  promptId,
  initial,
  projects,
  paused = false,
  gone = false,
  onSave,
  onCancel,
  onDirty,
  onRegisterSave,
}: {
  /** The saved prompt being edited; absent for a new one. */
  promptId?: string;
  initial: QuickPromptDraft;
  projects: ProjectChoice[];
  /** Whether it is paused right now, which is changed on its row and not here. */
  paused?: boolean;
  /** Whether it has left the list since it was opened: run, or deleted. */
  gone?: boolean;
  /** Whether it was saved. */
  onSave: (draft: QuickPromptDraft) => boolean;
  onCancel: () => void;
  /** Told when there starts, or stops, being something to lose. */
  onDirty: (dirty: boolean) => void;
  /** Given the way to save this from outside, and null once it is gone. */
  onRegisterSave: (save: (() => boolean) | null) => void;
}) {
  const [draft, setDraft] = useState(initial);
  /** A save was asked for that could not go through. */
  const [refused, setRefused] = useState(false);
  // A one-off whose minute comes up under an unsaved edit waits for the edit.
  // Only once something changed: an editor left open and untouched is no reason
  // to keep a prompt from running.
  const [opened] = useState(initial);
  const changed = !jsonEqual(draft, opened);
  // And only a timed one: a button is not waiting to run.
  const holds = promptId !== undefined && changed && isTimed(opened);
  useEffect(() => {
    if (promptId === undefined || !holds) return;
    holdPrompt(promptId);
    return () => releasePrompt(promptId);
  }, [promptId, holds]);
  useEffect(() => {
    onDirty(changed);
  }, [changed, onDirty]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    textRef.current?.focus();
  }, []);
  // `schedule` and `at` are null when off, and a string (maybe still empty)
  // while on, so picking one does not need a valid value to show its field.
  // At most one is on: a cron replaces a one-off.
  const scheduled = draft.schedule !== null;
  const once = !scheduled && draft.at !== null;
  const timed = scheduled || once;
  const where: Where = timed ? "timed" : draft.newSession ? "new" : "here";
  // A follow-up goes to the session that asked for it, in that session's mode.
  const followUp = timed && draft.session !== null;
  const opensSession = where !== "here" && !followUp;

  const setWhere = (next: Where) => {
    if (next === where) return;
    setDraft({
      ...draft,
      newSession: next !== "here",
      schedule: next === "timed" ? "" : null,
      at: null,
    });
  };

  const cronHint = scheduled
    ? draft.schedule!.trim() === ""
      ? "minute hour day month weekday"
      : nextCaption(draft.schedule!, new Date())
    : "";
  const cronBad = scheduled && draft.schedule!.trim() !== "" && !parseCron(draft.schedule!).ok;
  const onceTime = once ? Date.parse(draft.at!) : NaN;
  const onceHint = Number.isNaN(onceTime)
    ? "pick a day and time"
    : onceTime <= Date.now()
      ? gone
        ? "that time has passed: pick a new one"
        : `in the past: runs as soon as it is ${paused ? "resumed" : "saved"}`
      : `${formatRun(new Date(onceTime), new Date())}, late if mangouste was closed`;

  const problem = draftProblem(draft, gone, new Date());
  const save = (): boolean => {
    // Asked again on the spot: a time that was ahead when this was drawn may
    // not be any more.
    const landed = draftProblem(draft, gone, new Date()) === null && onSave(draft);
    setRefused(!landed);
    return landed;
  };
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    onRegisterSave(() => saveRef.current());
    return () => onRegisterSave(null);
  }, [onRegisterSave]);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };

  return (
    <div className="prompt-form" onKeyDown={onKeyDown}>
      <input
        className="prompt-form-title"
        placeholder={deriveLabel(draft.text) || "Label (defaults to the first line)"}
        value={draft.label}
        onChange={(event) => setDraft({ ...draft, label: event.target.value })}
        spellCheck={false}
      />
      <textarea
        ref={textRef}
        className="prompt-form-text"
        rows={5}
        placeholder="What to send to the session"
        value={draft.text}
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        spellCheck={false}
      />
      <div className="prompt-form-fields">
        <Field label="Runs">
          {followUp ? (
            <span className="prompt-form-note">
              Follow-up in session <code>{draft.session!.slice(0, 8)}</code>, in its own mode
            </span>
          ) : (
            <Segmented<Where>
              value={where}
              onChange={setWhere}
              options={[
                ["here", "This session", "Into the session in front"],
                ["new", "New session", "Always opens its own session"],
                ["timed", "Scheduled", "Opens a new session and sends, on its own"],
              ]}
            />
          )}
          {!timed && (
            <label className="prompt-form-check">
              <input
                type="checkbox"
                checked={draft.submit}
                onChange={(event) => setDraft({ ...draft, submit: event.target.checked })}
              />
              Send straight away, rather than leave it in the composer
            </label>
          )}
        </Field>

        {timed && (
          <Field label="When">
            <Segmented<"repeat" | "once">
              value={scheduled ? "repeat" : "once"}
              onChange={(next) =>
                setDraft({
                  ...draft,
                  schedule: next === "repeat" ? "" : null,
                  at: next === "once" ? "" : null,
                })
              }
              options={[
                ["repeat", "Repeat"],
                ["once", "Once"],
              ]}
            />
            {scheduled ? (
              <>
                <input
                  className="prompt-form-input prompt-form-mono"
                  placeholder="cron, e.g. 0 9 * * 1-5 or @daily"
                  value={draft.schedule!}
                  data-error={cronBad}
                  onChange={(event) => setDraft({ ...draft, schedule: event.target.value })}
                  spellCheck={false}
                />
                <div className="prompt-form-chips">
                  {CRON_PRESETS.map(([label, cron]) => (
                    <button
                      key={cron}
                      type="button"
                      className="prompt-form-chip"
                      data-active={draft.schedule!.trim() === cron}
                      onClick={() => setDraft({ ...draft, schedule: cron })}
                      title={cron}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="prompt-form-hint" data-error={cronBad}>
                  {cronHint} · only while mangouste is open
                </span>
              </>
            ) : (
              <>
                <OnceField at={draft.at} onChange={(at) => setDraft({ ...draft, at })} />
                <span className="prompt-form-hint" data-error={problem !== null && draft.text.trim() !== ""}>
                  {onceHint}
                </span>
              </>
            )}
          </Field>
        )}

        {opensSession && (
          <Field label="Repo">
            <select
              className="prompt-form-input"
              value={draft.project ?? ""}
              onChange={(event) => setDraft({ ...draft, project: event.target.value || null })}
              title="The repo the new session opens in"
            >
              <option value="">Active repo</option>
              {/* A saved repo that no scan finds any more stays pickable, rather
                  than the select silently showing "Active repo" over it. */}
              {draft.project && !projects.some((choice) => choice.path === draft.project) && (
                <option value={draft.project}>{projectName(draft.project)} (not found)</option>
              )}
              {projects.map((choice) => (
                <option key={choice.path} value={choice.path} title={choice.path}>
                  {choice.label}
                </option>
              ))}
            </select>
          </Field>
        )}

        {opensSession && (
          <Field label="Mode">
            <Segmented<PromptMode | "app">
              value={draft.permissionMode ?? "app"}
              danger="bypassPermissions"
              onChange={(next) => {
                const { permissionMode: _, ...rest } = draft;
                setDraft(next === "app" ? rest : { ...rest, permissionMode: next });
              }}
              options={[
                ["app", "app", "Whatever the app-wide permission mode is"],
                ...PROMPT_MODES.map((mode) => [mode, MODE_LABELS[mode]] as const),
              ]}
            />
            {draft.permissionMode === undefined && draft.origin !== null && timed && (
              <span className="prompt-form-hint">made by a session: runs in default, or plan</span>
            )}
          </Field>
        )}
      </div>
      <div className="prompt-form-footer">
        <span className="prompt-form-hint" data-error={refused && problem !== null}>
          {refused && problem !== null
            ? `Not saved: ${problem}`
            : timed && paused
              ? "Paused: saving does not resume it"
              : "Ctrl+Enter to save"}
        </span>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="button button-primary"
          disabled={problem !== null}
          title={problem === null ? undefined : `Cannot save: ${problem}`}
          onClick={save}
        >
          Save
        </button>
      </div>
    </div>
  );
}
