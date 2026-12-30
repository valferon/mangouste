/**
 * When to ask git for a status next.
 *
 * A status walks the whole worktree. In a repo where that takes three seconds,
 * one every ten would be a third of a core spent on colouring file names, and
 * one after every write claude makes would be all of it. So every wait is set
 * against what the last one cost.
 */

/** Long enough that a checkout's batches cost one status, not one each. */
export const SETTLE_MS = 400;

/** The Source Control pane's own pace. The watcher reports names, not writes. */
export const POLL_MS = 10_000;

/** How many times longer than a status takes to wait with nothing known to have changed. */
const POLL_RATIO = 20;
/** The same when something has. Sooner, and still most of the time not running. */
const CHANGE_RATIO = 4;

/** The last status: when it was done, and how long it took. */
export interface LastStatus {
  endedAt: number;
  cost: number;
}

/** When the next one is due if nothing is heard before. */
export const nextPoll = ({ endedAt, cost }: LastStatus): number =>
  endedAt + Math.max(POLL_MS, cost * POLL_RATIO);

/** When it is due once something changed at `now`, given it was due at `dueAt`. */
export const afterChange = (now: number, { endedAt, cost }: LastStatus, dueAt: number): number =>
  Math.min(dueAt, Math.max(now + SETTLE_MS, endedAt + cost * CHANGE_RATIO));
