/**
 * What the schedule looks like laid out as a list: what repeats and what runs
 * once, or by the repo it is for.
 *
 * The clock in `App` asks one question, "does anything fire this minute", and
 * needs none of this. These are the questions a person asks of twenty prompts:
 * what runs on its own, when is each one set for, which repo is this one for.
 * All of it is worked out from the list and a `now`, so nothing here is stored
 * and nothing can disagree with what the clock will do.
 */

import { clockText, dateText, daysAhead, formatRun, nextRun, parseCron } from "./cron";
import { describeCron } from "./cronText";
import type { Foldable } from "./promptFolds";
import { isTimed, type QuickPrompt } from "./quickPrompts";
import { repoLabel } from "./visitedRepos";

const MINUTE_MS = 60_000;

/** From this far off a day and a month name a nearer date than the one meant. */
const YEAR_DAYS = 365;

export interface PlanRow {
  prompt: QuickPrompt;
  /** Null when it is paused, or when its cron never fires. */
  next: Date | null;
}

export interface PlanSection extends Foldable {
  label: string;
  rows: PlanRow[];
  paused: number;
}

export interface RepoSection extends PlanSection {
  /** The repo, or null for whichever one is active when the run comes up. */
  project: string | null;
}

/** When an unpaused prompt next runs: null for never, a past time for due now. */
export function nextOf(prompt: QuickPrompt, now: Date): Date | null {
  if (prompt.paused) return null;
  if (prompt.schedule === null) return prompt.at === null ? null : new Date(prompt.at);
  const parsed = parseCron(prompt.schedule);
  return parsed.ok ? nextRun(parsed.cron, now) : null;
}

/** A one-off whose time has gone by. */
export const isOverdue = (prompt: QuickPrompt, now: Date): boolean =>
  prompt.schedule === null && prompt.at !== null && Date.parse(prompt.at) <= now.getTime();

/** Where a prompt comes among its kind: a one-off's moment, a repeat's first minute of the day. */
function placeOf({ schedule, at }: QuickPrompt): number {
  if (schedule === null) return at === null ? 0 : Date.parse(at);
  const parsed = parseCron(schedule);
  return parsed.ok ? Math.min(...parsed.cron.hour) * 60 + Math.min(...parsed.cron.minute) : 0;
}

/**
 * Repeats by time of day, then one-offs by date, then what is paused.
 *
 * Not by which runs next: that turns the list over every time one has run, and
 * a schedule you know by its place has to stay in it. Names settle a tie, or a
 * dozen prompts at nine o'clock would trade places when one of them is saved.
 */
function bySchedule({ prompt: a }: PlanRow, { prompt: b }: PlanRow): number {
  return (
    Number(a.paused === true) - Number(b.paused === true) ||
    Number(a.schedule === null) - Number(b.schedule === null) ||
    placeOf(a) - placeOf(b) ||
    a.label.localeCompare(b.label)
  );
}

const rowsOf = (prompts: readonly QuickPrompt[], now: Date): PlanRow[] =>
  prompts
    .filter(isTimed)
    .map((prompt) => ({ prompt, next: nextOf(prompt, now) }))
    .sort(bySchedule);

const sectionOf = (key: string, label: string, rows: PlanRow[]): PlanSection => ({
  key,
  label,
  rows,
  paused: rows.filter((row) => row.prompt.paused).length,
  folded: false,
});

/** Every timed prompt once, under whether it repeats. Empty sections are left out. */
export function planByKind(prompts: readonly QuickPrompt[], now: Date): PlanSection[] {
  const rows = rowsOf(prompts, now);
  return [
    sectionOf("recurring", "Recurring", rows.filter((row) => row.prompt.schedule !== null)),
    sectionOf("once", "One-off", rows.filter((row) => row.prompt.schedule === null)),
  ].filter((section) => section.rows.length > 0);
}

/** Every timed prompt once, under its repo. Repos by name, so each keeps its place. */
export function planByRepo(prompts: readonly QuickPrompt[], now: Date): RepoSection[] {
  const rows = rowsOf(prompts, now);
  return [...new Set(rows.map((row) => row.prompt.project))]
    .map((project): RepoSection => {
      const mine = rows.filter((row) => row.prompt.project === project);
      return { ...sectionOf(`repo:${project ?? ""}`, projectLabel(project), mine), project };
    })
    .sort((a, b) => {
      if ((a.project === null) !== (b.project === null)) return a.project === null ? 1 : -1;
      return a.label.localeCompare(b.label) || a.key.localeCompare(b.key);
    });
}

/** The whole schedule in a few words, for its heading. Empty when there is none. */
export function scheduleHint(prompts: readonly QuickPrompt[], now: Date): string {
  const timed = prompts.filter(isTimed);
  if (timed.length === 0) return "";
  const times = timed.flatMap((prompt) => nextOf(prompt, now)?.getTime() ?? []);
  const due = times.filter((time) => time <= now.getTime()).length;
  if (due > 0) return `${due} due now`;
  if (times.length > 0) return `next ${countdown(new Date(Math.min(...times)), now)}`;
  return timed.every((prompt) => prompt.paused) ? "all paused" : "nothing to come";
}

/** `in 2h 15m`: the two largest units, and never a zero one. */
export function countdown(when: Date, now: Date): string {
  const left = when.getTime() - now.getTime();
  if (left <= 0) return "now";
  const minutes = Math.ceil(left / MINUTE_MS);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `in ${hours}h` : `in ${hours}h ${minutes % 60}m`;
  // From the rounded hours, not from `left` again: half a minute short of a day
  // is 24 hours here and no days there, which read "in 0d 23h".
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest === 0 || days >= 7 ? `in ${days}d` : `in ${days}d ${rest}h`;
}

/** A one-off's date and time, with the year where the date alone would mislead. */
function dateAndTime(when: Date, now: Date): string {
  const year = Math.abs(daysAhead(when, now)) >= YEAR_DAYS ? ` ${when.getFullYear()}` : "";
  return `${dateText(when)}${year} ${clockText(when)}`;
}

/**
 * What a prompt is set for, as its row says it: "Weekdays 09:00", "5 Jan 09:00".
 *
 * The schedule and not the next run, and never "today" or "tomorrow": those are
 * true for a day, and make the same prompt read differently each time you look.
 */
export function scheduleText(prompt: QuickPrompt, now: Date): string {
  if (prompt.schedule !== null) return describeCron(prompt.schedule);
  if (prompt.at === null) return "";
  const when = dateAndTime(new Date(prompt.at), now);
  return isOverdue(prompt, now) ? `was due ${when}` : when;
}

/** All of a row's "when", for its tooltip: the cron behind the words, and when next. */
export function whenText({ prompt, next }: PlanRow, now: Date): string {
  const text = scheduleText(prompt, now);
  if (prompt.schedule === null) return `Once, ${text}`;
  const cron = prompt.schedule === text ? "" : ` (${prompt.schedule})`;
  if (next !== null) return `${text}${cron}, next ${formatRun(next, now)}`;
  return `${text}${cron}${prompt.paused ? "" : ", never: no date matches"}`;
}

export const projectLabel = (project: string | null): string =>
  project ? repoLabel(project) : "Active repo";

/** Prompts matching every word of `query`, on anything a row or its tooltip says about them. */
export function filterPrompts(
  prompts: readonly QuickPrompt[],
  query: string,
  now: Date,
): QuickPrompt[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return [...prompts];
  return prompts.filter((prompt) => {
    const hay = [
      prompt.label,
      prompt.text,
      ...(prompt.newSession ? [projectLabel(prompt.project)] : []),
      ...(prompt.session ? ["Follow-up"] : []),
      ...(isTimed(prompt) ? [scheduleText(prompt, now), prompt.schedule ?? "Once"] : []),
    ]
      .join("\n")
      .toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}
