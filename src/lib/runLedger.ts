/**
 * What became of each scheduled prompt's last run, as far as this app knows:
 * the clock's, or one started by hand from its row.
 *
 * A schedule fires behind whatever you are doing, and the status line that said
 * so is gone by the next message. Without a record, a prompt that has been
 * skipped every morning for a week looks exactly like one that runs.
 *
 * It holds what was handed over, not how the session went: "handed to a session"
 * or "skipped, because". Whether the work got done is in the session, and
 * claiming it here would be a guess with a tick beside it.
 */

import { clockText, dateText, daysAhead, WEEKDAY_NAMES } from "./cron";
import { isRecord, KEYS, readJson, writeJson } from "./persist";

export interface RunEntry {
  /** When it fired, epoch ms. */
  at: number;
  outcome: "started" | "skipped";
  /** Why it was skipped. Null for a run that was handed over. */
  reason: string | null;
  /** The tab it was handed to, which is how its session gets its name here. */
  tab: string | null;
  /** The session it became, once `claude` has said what it is. */
  session: string | null;
}

/** Prompt id to its last run. */
export type RunLedger = Readonly<Record<string, RunEntry>>;

/** Most entries kept. Past the timed prompts a list can hold, with room over. */
export const MAX_RUNS = 100;
/** A reason is a phrase in a row, not a log. */
const MAX_REASON = 200;

/** Fired when this window writes the ledger; `storage` reaches the others. */
export const RUNS_CHANGED_EVENT = "mangouste:prompt-runs-changed";
export const RUNS_KEY = KEYS.prefs.promptRuns;

export const started = (when: Date, tab: string | null, session: string | null = null): RunEntry => ({
  at: when.getTime(),
  outcome: "started",
  reason: null,
  tab,
  session,
});

export const skipped = (when: Date, reason: string): RunEntry => ({
  at: when.getTime(),
  outcome: "skipped",
  reason: reason.slice(0, MAX_REASON),
  tab: null,
  session: null,
});

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function isRun(value: unknown): value is RunEntry {
  return (
    isRecord(value) &&
    typeof value.at === "number" &&
    Number.isFinite(value.at) &&
    (value.outcome === "started" || value.outcome === "skipped") &&
    isTextOrNull(value.reason) &&
    isTextOrNull(value.tab) &&
    isTextOrNull(value.session)
  );
}

/** The entries that are runs. One bad one costs that prompt its caption. */
export function cleanRuns(value: unknown): RunLedger {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, RunEntry] => isRun(entry[1])),
  );
}

export function readRuns(): RunLedger {
  return cleanRuns(readJson<Record<string, unknown>>(RUNS_KEY, {}, isRecord));
}

export function writeRuns(ledger: RunLedger): void {
  writeJson(RUNS_KEY, ledger);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RUNS_CHANGED_EVENT));
}

/**
 * The ledger with `run` as prompt `id`'s last one.
 *
 * Entries for prompts no longer in `liveIds` go on the way, as `claimMinute`
 * does it, and the cap drops the oldest rather than the newest.
 */
export function recordRun(
  ledger: RunLedger,
  id: string,
  run: RunEntry,
  liveIds: ReadonlySet<string>,
): RunLedger {
  const kept = Object.entries({ ...ledger, [id]: run })
    .filter(([key]) => key === id || liveIds.has(key))
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_RUNS);
  return Object.fromEntries(kept);
}

/**
 * The ledger once `tab` has turned out to hold `session`, or null when no run
 * there needed telling. A new session has no id until `claude` is up, well
 * after its run was written down. Only the first id counts: a `/clear` gives the
 * tab another one, and the run is in the session it was sent to.
 */
export function attachSession(ledger: RunLedger, tab: string, session: string): RunLedger | null {
  const waiting = Object.entries(ledger).filter(([, run]) => run.tab === tab && run.session === null);
  if (waiting.length === 0) return null;
  return { ...ledger, ...Object.fromEntries(waiting.map(([id, run]) => [id, { ...run, session }])) };
}

/**
 * Whether it has been handed to a session today, by the calendar. Not that it
 * went well there, which is why the tick this draws says "ran" and not "done".
 */
export const ranToday = (run: RunEntry | null, now: Date): boolean =>
  run !== null && run.outcome === "started" && daysAhead(new Date(run.at), now) === 0;

export interface RunText {
  text: string;
  title: string;
  skipped: boolean;
}

/** A run as a row says it: short text, and the whole of it for the tooltip. */
export function describeRun(run: RunEntry, now: Date): RunText {
  const when = new Date(run.at);
  const ago = -daysAhead(when, now);
  const short =
    ago <= 0
      ? clockText(when)
      : ago === 1
        ? `yesterday ${clockText(when)}`
        : ago < 7
          ? `${WEEKDAY_NAMES[when.getDay()]} ${clockText(when)}`
          : dateText(when);
  const full = `${WEEKDAY_NAMES[when.getDay()]} ${dateText(when)} ${clockText(when)}`;
  if (run.outcome === "skipped") {
    const reason = run.reason ?? "no reason recorded";
    return { text: `skipped: ${reason}`, title: `Skipped ${full}: ${reason}`, skipped: true };
  }
  return {
    text: `ran ${short}`,
    title: `Handed to a session ${full}. How it went is in the session.`,
    skipped: false,
  };
}
