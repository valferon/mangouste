import type { MouseEvent } from "react";
import { CheckIcon, HistoryIcon, OverflowIcon, PauseIcon, ResumeIcon, SendIcon } from "../lib/icons";
import { useMenu } from "../lib/menu";
import type { QuickPrompt } from "../lib/quickPrompts";
import { describeRun, ranToday, type RunEntry } from "../lib/runLedger";
import { isOverdue, scheduleText, whenText, type PlanRow } from "../lib/schedulePlan";
import { openRowMenu, timedMenu, type TimedActions } from "./scheduleMenu";

/** Where it goes, which the row leaves to its tooltip and to the list by repo. */
const whereText = (prompt: QuickPrompt): string =>
  prompt.session
    ? `Follow-up in session ${prompt.session.slice(0, 8)}${prompt.project ? `, ${prompt.project}` : ""}`
    : `New session in ${prompt.project ?? "whichever repo is active"}`;

/** What the resume button will do, which for an overdue one-off is run it. */
const resumeTitle = (prompt: QuickPrompt, now: Date): string =>
  isOverdue(prompt, now) ? "Resume: its time has passed, so it runs at once" : "Resume";

/** What can be done to it without opening it: under the pointer, or once it has the focus. */
function RowActions({
  prompt,
  run,
  now,
  actions,
  onMenu,
}: {
  prompt: QuickPrompt;
  run: RunEntry | null;
  now: Date;
  actions: TimedActions;
  onMenu: (event: MouseEvent) => void;
}) {
  const session = run?.session ?? null;
  return (
    <span className="timed-actions">
      {run !== null && session !== null && (
        <button
          className="icon-button"
          onClick={() => actions.onOpenSession(session)}
          title={`Open its last run (${describeRun(run, now).text})`}
        >
          <HistoryIcon />
        </button>
      )}
      <button className="icon-button" onClick={() => actions.onRun(prompt)} title="Run now, in front">
        <SendIcon />
      </button>
      <button
        className="icon-button"
        onClick={() => actions.onPause([prompt], !prompt.paused)}
        title={prompt.paused ? resumeTitle(prompt, now) : "Pause"}
      >
        {prompt.paused ? <ResumeIcon /> : <PauseIcon />}
      </button>
      <button className="icon-button" onClick={onMenu} title="More">
        <OverflowIcon />
      </button>
    </span>
  );
}

/**
 * One scheduled prompt, on one line: its name, and what it is set for.
 *
 * A click opens it to read or change. Not to run: these are the prompts that
 * act on their own, some of them in bypass mode, and a list you come to in order
 * to tidy up must not start one because you clicked on it.
 *
 * A tick before the name is a run that went out today; the tooltip says when.
 *
 * A run that was skipped gets a second line. It is the one thing here that is
 * wrong, and it was behind a tooltip on the prompts that needed it most.
 */
export function ScheduledRow({
  row,
  run,
  now,
  actions,
}: {
  row: PlanRow;
  run: RunEntry | null;
  now: Date;
  actions: TimedActions;
}) {
  const menu = useMenu();
  const { prompt, next } = row;
  const last = run === null ? null : describeRun(run, now);
  const openMenu = (event: MouseEvent) =>
    openRowMenu(menu, event, timedMenu(prompt, run?.session ?? null, now, actions));
  return (
    <div
      className="timed-row"
      data-prompt={prompt.id}
      data-paused={prompt.paused === true}
      onContextMenu={openMenu}
    >
      <div className="timed-line">
        {ranToday(run, now) && (
          <span className="timed-ran" role="img" aria-label="Ran today">
            <CheckIcon />
          </span>
        )}
        <button
          type="button"
          className="timed-open"
          onClick={() => actions.onEdit(prompt)}
          title={[
            prompt.label,
            whenText(row, now),
            whereText(prompt),
            ...(last ? [last.title] : []),
            `\n${prompt.text}`,
          ].join("\n")}
        >
          {prompt.label}
        </button>
        <RowActions prompt={prompt} run={run} now={now} actions={actions} onMenu={openMenu} />
        <span
          className="timed-when"
          data-due={next !== null && next.getTime() <= now.getTime()}
          data-never={next === null && !prompt.paused}
        >
          {prompt.paused && <PauseIcon />}
          {scheduleText(prompt, now)}
        </span>
      </div>
      {last?.skipped && <div className="timed-skipped">{last.text}</div>}
    </div>
  );
}
