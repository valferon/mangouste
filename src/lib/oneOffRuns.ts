/**
 * One-off prompts between "handed to a pane" and "sent by it".
 *
 * A one-off leaves the list once it has run. It used to leave as soon as its
 * text was handed to a tab, which is not the same thing: `claude` still has to
 * start, and a tab closed or a start refused in between lost the prompt with
 * nothing left to retry. So the hand-off is remembered here, and the prompt
 * stays listed until the pane says it has taken the turn. Until then the
 * schedule clock's own memory of the attempt keeps it from running twice.
 */

import { attemptKey, type QuickPrompt } from "./quickPrompts";
import { servedUpTo, type RequestChannel } from "./servedRequests";

/** The request a run became, in the terms `servedRequests` tracks it by. */
export interface Handoff {
  pane: string;
  channel: RequestChannel;
  token: number;
}

/** A hand-off not known to be sent yet, with the text that went into it. */
export interface InFlight extends Handoff {
  text: string;
}

/** The id of the prompt an attempt was at. See `attemptKey`. */
export const promptOf = (attempt: string): string => String((JSON.parse(attempt) as unknown[])[0]);

/**
 * What was tried, by `attemptKey`: the text and mode it was tried with.
 *
 * Kept beside the key and not in it. The key also takes a sent prompt off the
 * list, and one reworded in the moment it went out has still run.
 */
export type Tried = ReadonlyMap<string, string>;

const contentOf = (prompt: QuickPrompt): string =>
  JSON.stringify([prompt.text, prompt.permissionMode ?? null]);

export const withTried = (tried: Tried, prompt: QuickPrompt): Tried =>
  new Map([...tried, [attemptKey(prompt), contentOf(prompt)]]);

export const withoutTried = (tried: Tried, attempts: readonly string[]): Tried =>
  new Map([...tried].filter(([attempt]) => !attempts.includes(attempt)));

/** Whether this very prompt has had its go. One edited since has not. */
export const wasTried = (tried: Tried, prompt: QuickPrompt): boolean =>
  tried.get(attemptKey(prompt)) === contentOf(prompt);

/** The attempts whose pane has taken the turn, by `attemptKey`. */
export function sentAttempts(inFlight: ReadonlyMap<string, Handoff>): string[] {
  return [...inFlight]
    .filter(([, { pane, channel, token }]) => servedUpTo(pane, channel) >= token)
    .map(([attempt]) => attempt);
}

/**
 * The attempts still waiting on their pane that are no longer wanted as sent.
 *
 * Deleted, paused, given another text, time or place, or open in the editor with
 * changes not saved yet (`heldId`). A pane can take its time, or never come up at all,
 * and a prompt changed meanwhile went out with its old text and took the edit
 * off the list with it. What was withdrawn is due again, as the prompt now is.
 *
 * Only turns sent as they are. A `paste` is in its composer by the next render,
 * and what is in a composer is yours to clear.
 */
export function staleAttempts(
  inFlight: ReadonlyMap<string, InFlight>,
  prompts: readonly QuickPrompt[],
  heldId: string | null,
): string[] {
  const listed = new Map(prompts.map((prompt) => [attemptKey(prompt), prompt]));
  return [...inFlight]
    .filter(([attempt, { channel, text }]) => {
      const prompt = listed.get(attempt);
      return channel === "direct" && (prompt?.text !== text || prompt.id === heldId || prompt.paused === true);
    })
    .map(([attempt]) => attempt);
}

/**
 * The list without the attempts in `sent`.
 *
 * By attempt and not by id: a prompt given a new time while its old run was on
 * its way out is a run still to come.
 */
export function withoutAttempts(
  prompts: readonly QuickPrompt[],
  sent: readonly string[],
): QuickPrompt[] {
  return prompts.filter((prompt) => !sent.includes(attemptKey(prompt)));
}
