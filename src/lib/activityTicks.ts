/**
 * How often the chat's activity line moves.
 *
 * It sits inside the log's scroller for as long as a turn runs, so its timers
 * are a steady cost and not a passing one. See `.activity-spinner` in
 * styles.css for what each part of it was measured at.
 */

/** One spinner frame. Slow enough to be cheap, quick enough to read as alive. */
export const SPINNER_MS = 250;

const SECOND_MS = 1000;

/**
 * How long until the time since `startedAt` reaches its next whole second.
 *
 * Aimed at the boundary rather than a plain one-second interval: a timer that
 * fires a little late each time drifts across it, and the counter then jumps
 * from 4s to 6s.
 */
export function msToNextSecond(now: number, startedAt: number | null): number {
  if (startedAt === null) return SECOND_MS;
  const into = (now - startedAt) % SECOND_MS;
  return into < 0 ? -into : SECOND_MS - into;
}
