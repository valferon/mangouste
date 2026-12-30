/**
 * Sending the turns a pane was handed from outside its composer.
 *
 * A typed message moves the session onto the account in effect before it goes.
 * A scheduled follow-up skipped that step, so after an account switch it went
 * to the process still on the old account, failed on the limit that caused the
 * switch, and was gone. These are the steps in the order both have to follow.
 */

export interface DirectSteps<T> {
  /** The turns not sent yet, oldest first. Read again before each send. */
  pending: () => T[];
  /** A turn is in flight. */
  running: () => boolean;
  /** The process is up and the pane is still there. */
  alive: () => boolean;
  /** Respawn onto the account in effect, if the process is on another. */
  move: () => Promise<void>;
  /** Record a turn as sent. Called only just before `send`. */
  serve: (turn: T) => void;
  send: (turn: T) => Promise<void>;
}

/**
 * Send everything pending, in order, moving accounts first when idle.
 *
 * Idle only: a turn in flight is the old account's, and these queue behind it
 * in that same process. A move that failed leaves every turn unserved, so they
 * go when the process is next up instead of being counted as sent.
 */
export async function sendDirectTurns<T>(steps: DirectSteps<T>): Promise<void> {
  if (steps.pending().length === 0) return;
  if (!steps.running()) await steps.move();
  while (steps.alive()) {
    const [turn] = steps.pending();
    if (turn === undefined) return;
    steps.serve(turn);
    await steps.send(turn);
  }
}

/**
 * `run`, with callers that overlap sharing one run.
 *
 * A typed message and a follow-up can both find the process on the wrong
 * account. Two restarts would kill the first one's turn, so whoever comes
 * second waits for the move already under way.
 */
export function shareInFlight(run: () => Promise<void>): () => Promise<void> {
  let current: Promise<void> | null = null;
  return () => {
    current ??= run().finally(() => {
      current = null;
    });
    return current;
  };
}
