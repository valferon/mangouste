import { useMemo } from "react";
import { ClockIcon, PauseIcon, PlusIcon, RepoIcon, ResumeIcon } from "../lib/icons";
import { isTimed, type QuickPrompt } from "../lib/quickPrompts";
import type { RunLedger } from "../lib/runLedger";
import {
  isOverdue,
  planByKind,
  planByRepo,
  scheduleHint,
  type PlanSection,
  type RepoSection,
} from "../lib/schedulePlan";
import type { Foldable } from "../lib/promptFolds";
import { PromptSection, PromptSubsection } from "./PromptSection";
import { ScheduledRow } from "./ScheduledRow";
import type { TimedActions } from "./scheduleMenu";

export const GROUPINGS = ["kind", "repo"] as const;
export type Grouping = (typeof GROUPINGS)[number];

const SECTION: Foldable = { key: "scheduled", folded: false };

/** `5`, or `5, 2 paused` where the heading does not already say so. */
const countText = (count: number, paused: number): string =>
  paused === 0 ? String(count) : `${count}, ${paused === count ? "all" : paused} paused`;

/** Pause or resume a whole repo, and add to it. */
function RepoTools({
  section,
  now,
  onPause,
  onNew,
}: {
  section: RepoSection;
  now: Date;
  onPause: TimedActions["onPause"];
  onNew: (project: string | null) => void;
}) {
  const allPaused = section.paused === section.rows.length;
  const overdue = section.rows.filter((row) => isOverdue(row.prompt, now)).length;
  const resume = `Resume all in ${section.label}${
    overdue === 0 ? "" : `: ${overdue} past ${overdue === 1 ? "its" : "their"} time, run at once`
  }`;
  return (
    <>
      <button
        className="icon-button"
        onClick={() =>
          onPause(
            section.rows.map((row) => row.prompt),
            !allPaused,
          )
        }
        title={allPaused ? resume : `Pause all in ${section.label}`}
      >
        {allPaused ? <ResumeIcon /> : <PauseIcon />}
      </button>
      <button
        className="icon-button"
        onClick={() => onNew(section.project)}
        title={`New scheduled prompt in ${section.label}`}
      >
        <PlusIcon />
      </button>
    </>
  );
}

/**
 * Everything that runs on its own, each prompt once: under whether it repeats
 * or runs once, or under the repo it is for.
 *
 * All of them, with nowhere else to look. It listed the next few and left the
 * rest to a tab, and a list that shows you some of what runs behind your back
 * is one you have to go and check.
 */
export function ScheduledPrompts({
  prompts,
  filtering,
  grouping,
  onGrouping,
  now,
  runs,
  isFolded,
  onFold,
  confirming,
  renderConfirm,
  actions,
  onNew,
}: {
  prompts: readonly QuickPrompt[];
  /** A filter hides some of them, so nothing here may act on "all". */
  filtering: boolean;
  grouping: Grouping;
  onGrouping: (grouping: Grouping) => void;
  now: Date;
  runs: RunLedger;
  isFolded: (section: Foldable) => boolean;
  onFold: (section: Foldable, folded: boolean) => void;
  /** The row asking "delete?", drawn by the pane as it does its own. */
  confirming: string | null;
  renderConfirm: (prompt: QuickPrompt) => React.ReactNode;
  actions: TimedActions;
  /** Start a new one, in a repo or in whichever is active. */
  onNew: (project: string | null) => void;
}) {
  const timed = useMemo(() => prompts.filter(isTimed), [prompts]);
  const byRepo = grouping === "repo";
  const sections = useMemo<Array<PlanSection | RepoSection>>(
    () => (byRepo ? planByRepo(timed, now) : planByKind(timed, now)),
    [timed, now, byRepo],
  );
  if (filtering && timed.length === 0) return null;

  return (
    <PromptSection
      title="Scheduled"
      hint={scheduleHint(timed, now)}
      hintTitle="These run on their own while mangouste is open. A repeat missed while it was closed is skipped; a one-off runs late."
      folded={isFolded(SECTION)}
      onFold={filtering ? null : (folded) => onFold(SECTION, folded)}
      tools={
        <>
          {timed.length > 0 && (
            <button
              className="icon-button"
              onClick={() => onGrouping(byRepo ? "kind" : "repo")}
              title={byRepo ? "Group by recurring and one-off" : "Group by repo"}
            >
              {byRepo ? <ClockIcon /> : <RepoIcon />}
            </button>
          )}
          <button className="icon-button" onClick={() => onNew(null)} title="New scheduled prompt">
            <PlusIcon />
          </button>
        </>
      }
    >
      {timed.length === 0 && (
        <div className="prompt-section-empty">
          Nothing runs on its own yet. A scheduled prompt opens a session by itself and sends, on a
          repeat or once.
        </div>
      )}
      {sections.map((section) => (
        <PromptSubsection
          key={section.key}
          title={section.label}
          hint={countText(section.rows.length, section.paused)}
          hintTitle={"project" in section ? (section.project ?? "Runs in whichever repo is active") : undefined}
          folded={isFolded(section)}
          onFold={filtering ? null : (folded) => onFold(section, folded)}
          tools={
            "project" in section && !filtering ? (
              <RepoTools section={section} now={now} onPause={actions.onPause} onNew={onNew} />
            ) : undefined
          }
        >
          {section.rows.map((row) =>
            confirming === row.prompt.id ? (
              renderConfirm(row.prompt)
            ) : (
              <ScheduledRow
                key={row.prompt.id}
                row={row}
                run={runs[row.prompt.id] ?? null}
                now={now}
                actions={actions}
              />
            ),
          )}
        </PromptSubsection>
      ))}
    </PromptSection>
  );
}
