import { beforeEach, describe, expect, it } from "vitest";
import {
  sentAttempts,
  promptOf,
  staleAttempts,
  wasTried,
  withoutAttempts,
  withoutTried,
  withTried,
  type Handoff,
  type InFlight,
} from "./oneOffRuns";
import { attemptKey, cleanPrompts } from "./quickPrompts";
import { forgetServed, markServed } from "./servedRequests";

const PANE = "chat|/r|s";
const handoff = (token: number, channel: Handoff["channel"] = "direct"): Handoff => ({
  pane: PANE,
  channel,
  token,
});

describe("sentAttempts", () => {
  beforeEach(forgetServed);

  it("is empty until the pane has sent the turn", () => {
    // The tab can be closed, or `claude` can fail to start, in between; a
    // one-off taken off the list by then is a one-off nobody ever sees run.
    expect(sentAttempts(new Map([["a", handoff(4)]]))).toEqual([]);
    markServed(PANE, "direct", 3);
    expect(sentAttempts(new Map([["a", handoff(4)]]))).toEqual([]);
  });

  it("names the ones it has, on the channel they went by", () => {
    markServed(PANE, "direct", 4);
    const inFlight = new Map([
      ["a", handoff(4)],
      ["b", handoff(5)],
      ["c", handoff(2, "paste")],
    ]);
    expect(sentAttempts(inFlight)).toEqual(["a"]);
  });
});

describe("promptOf", () => {
  it("is the prompt an attempt was at, whatever is in its id", () => {
    const [odd] = cleanPrompts([
      { id: 'a","b', label: "a", text: "a", submit: true, at: "2026-11-16T09:00:00.000Z" },
    ]);
    expect(promptOf(attemptKey(odd))).toBe('a","b');
  });
});

describe("wasTried", () => {
  const [due] = cleanPrompts([
    { id: "a", label: "a", text: "a", submit: true, newSession: true, at: "2026-11-16T09:00:00.000Z" },
  ]);
  const tried = withTried(new Map(), due);

  it("keeps one that could not run from going again on every tick", () => {
    expect(wasTried(new Map(), due)).toBe(false);
    expect(wasTried(tried, due)).toBe(true);
    expect(wasTried(tried, { ...due, label: "another name" })).toBe(true);
  });

  it("gives an edited one another go, as its editor says it will", () => {
    expect(wasTried(tried, { ...due, text: "b" })).toBe(false);
    expect(wasTried(tried, { ...due, permissionMode: "plan" })).toBe(false);
    expect(wasTried(tried, { ...due, project: "/r" })).toBe(false);
  });

  it("can be told to forget", () => {
    expect(wasTried(withoutTried(tried, [attemptKey(due)]), due)).toBe(false);
  });
});

describe("withoutAttempts", () => {
  const [due, other] = cleanPrompts([
    { id: "a", label: "a", text: "a", submit: true, at: "2026-11-16T09:00:00.000Z" },
    { id: "b", label: "b", text: "b", submit: true, at: "2026-11-16T09:00:00.000Z" },
  ]);

  it("takes out what was sent and nothing else", () => {
    expect(withoutAttempts([due, other], [attemptKey(due)])).toEqual([other]);
  });

  it("keeps a prompt moved to a new time while its old run was on the way", () => {
    const moved = { ...due, at: "2026-11-17T09:00:00.000Z" };
    expect(withoutAttempts([moved], [attemptKey(due)])).toEqual([moved]);
  });
});

describe("staleAttempts", () => {
  const [due] = cleanPrompts([
    { id: "a", label: "a", text: "old", submit: true, at: "2026-11-16T09:00:00.000Z", session: "s" },
  ]);
  const waiting = (over: Partial<InFlight> = {}) =>
    new Map([[attemptKey(due), { ...handoff(4), text: due.text, ...over }]]);

  it("leaves a prompt nobody touched", () => {
    expect(staleAttempts(waiting(), [due], null)).toEqual([]);
    expect(staleAttempts(waiting(), [due], "other")).toEqual([]);
  });

  it("names one that was deleted, reworded or moved", () => {
    const stale = [attemptKey(due)];
    expect(staleAttempts(waiting(), [], null)).toEqual(stale);
    expect(staleAttempts(waiting(), [{ ...due, text: "new" }], null)).toEqual(stale);
    const moved = { ...due, at: "2026-11-17T09:00:00.000Z" };
    expect(staleAttempts(waiting(), [moved], null)).toEqual(stale);
  });

  it("names one being edited, before the edit is saved", () => {
    expect(staleAttempts(waiting(), [due], "a")).toEqual([attemptKey(due)]);
    // Paused while its pane was still starting: it has not gone out, so it must not.
    expect(staleAttempts(waiting(), [{ ...due, paused: true }], null)).toEqual([attemptKey(due)]);
  });

  it("leaves a paste, which is in its composer already", () => {
    expect(staleAttempts(waiting({ channel: "paste" }), [], null)).toEqual([]);
  });
});
