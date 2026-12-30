/**
 * What a chat's log lets go of when it grows past its cap.
 *
 * A fan-out's forwarded frames are kept at every feedback level, so raising the
 * level shows what was already said. Counted against the same cap as the
 * conversation they pushed all of it out: 1500 frames nobody could see left an
 * empty log, and took an unanswered permission card with it while the CLI
 * still waited on the answer. So subagents have a budget of their own, and a
 * card nobody has answered is never dropped.
 */

export interface ItemBudget {
  /** Rows of the conversation itself: turns, notices, results, answered asks. */
  main: number;
  /** Forwarded subagent frames. */
  subagent: number;
}

interface Trimmable {
  kind: string;
  /** On a permission item: null until it is answered. */
  decided?: string | null;
}

const isSubagent = (item: Trimmable) => item.kind === "subagent";
const isOpenAsk = (item: Trimmable) => item.kind === "permission" && item.decided === null;

/**
 * `items` within `budget`, dropping the oldest of whichever kind is over.
 *
 * The same array comes back when nothing had to go. The list can end up over
 * budget only when it holds more open asks than the budget has room for.
 */
export function trimItems<T extends Trimmable>(items: T[], budget: ItemBudget): T[] {
  const subagents = items.filter(isSubagent).length;
  let extraSubagent = subagents - budget.subagent;
  let extraMain = items.length - subagents - budget.main;
  if (extraSubagent <= 0 && extraMain <= 0) return items;
  return items.filter((item) => {
    if (isSubagent(item)) return extraSubagent-- <= 0;
    if (extraMain <= 0 || isOpenAsk(item)) return true;
    extraMain -= 1;
    return false;
  });
}

/**
 * `next`, or `previous` when both hold the very same items.
 *
 * For a list filtered out of a bigger one: an item the filter hides changes
 * nothing, and the old array lets everything memoised on it stay as it is.
 */
export function keepIfSame<T>(previous: T[], next: T[]): T[] {
  return previous.length === next.length && next.every((item, index) => item === previous[index])
    ? previous
    : next;
}
