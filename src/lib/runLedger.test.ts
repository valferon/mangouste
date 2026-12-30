import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEYS } from "./persist";
import {
  attachSession,
  cleanRuns,
  describeRun,
  MAX_RUNS,
  ranToday,
  readRuns,
  recordRun,
  skipped,
  started,
  writeRuns,
  type RunLedger,
} from "./runLedger";

const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi);
const NOW = at(25, 12, 50);

describe("recordRun", () => {
  it("keeps the newest run of each prompt and drops the ones no longer listed", () => {
    const before: RunLedger = {
      a: started(at(24, 9), "tab-1"),
      gone: started(at(24, 9), "tab-2"),
    };
    const after = recordRun(before, "a", skipped(at(25, 9), "no repo"), new Set(["a", "b"]));
    expect(after).toEqual({ a: { at: at(25, 9).getTime(), outcome: "skipped", reason: "no repo", tab: null, session: null } });
    expect(before.a.outcome).toBe("started");
  });

  it("is capped, oldest out first", () => {
    const ids = Array.from({ length: MAX_RUNS + 5 }, (_, i) => `p${i}`);
    const ledger = ids.reduce<RunLedger>(
      (kept, id, i) => recordRun(kept, id, started(new Date(NOW.getTime() + i), null), new Set(ids)),
      {},
    );
    expect(Object.keys(ledger)).toHaveLength(MAX_RUNS);
    expect(ledger.p0).toBeUndefined();
    expect(ledger[`p${MAX_RUNS + 4}`]).toBeDefined();
  });
});

describe("attachSession", () => {
  it("names the session once its tab has one", () => {
    const ledger: RunLedger = { a: started(at(25, 9), "tab-1"), b: started(at(25, 9), "tab-2") };
    const next = attachSession(ledger, "tab-1", "s1");
    expect(next?.a.session).toBe("s1");
    expect(next?.b.session).toBeNull();
  });

  it("is null when there is nothing to write", () => {
    // Called for every session that starts, nearly none of them a scheduled run.
    const ledger: RunLedger = { a: { ...started(at(25, 9), "tab-1"), session: "s1" } };
    expect(attachSession(ledger, "tab-1", "s1")).toBeNull();
    expect(attachSession(ledger, "other", "s2")).toBeNull();
  });
});

describe("describeRun", () => {
  it("says when, briefly", () => {
    const text = (when: Date) => describeRun(started(when, null), NOW).text;
    expect(text(at(25, 9))).toBe("ran 09:00");
    expect(text(at(24, 22))).toBe("ran yesterday 22:00");
    expect(text(at(21, 9))).toBe("ran Mon 09:00");
    expect(text(at(12, 9))).toBe("ran 12 Dec");
  });

  it("gives the reason a run was skipped", () => {
    const run = describeRun(skipped(at(25, 9), "no repo to run it in"), NOW);
    expect(run).toMatchObject({ skipped: true, text: "skipped: no repo to run it in" });
    expect(run.title).toContain("09:00");
  });

  it("claims no more than that a session was given the prompt", () => {
    expect(describeRun(started(at(25, 9), null), NOW).title).toMatch(/handed to a session/i);
  });
});

describe("ranToday", () => {
  it("is a run handed over since midnight, not in the last 24 hours", () => {
    expect(ranToday(started(at(25, 0, 1), null), NOW)).toBe(true);
    expect(ranToday(started(at(24, 23, 59), null), NOW)).toBe(false);
    expect(ranToday(null, NOW)).toBe(false);
  });

  it("is not one that was skipped", () => {
    expect(ranToday(skipped(at(25, 9), "no repo"), NOW)).toBe(false);
  });
});

describe("the stored ledger", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("round trips", () => {
    const ledger: RunLedger = { a: started(at(25, 9), "tab-1") };
    writeRuns(ledger);
    expect(readRuns()).toEqual(ledger);
  });

  it("drops what is not a run and keeps the rest", () => {
    const good = started(at(25, 9), "tab-1");
    expect(cleanRuns({ good, bad: { at: "nine" }, worse: null, odd: { ...good, outcome: "won" } })).toEqual({ good });
    expect(cleanRuns([good])).toEqual({});
    store.set(KEYS.prefs.promptRuns, "{not json");
    expect(readRuns()).toEqual({});
  });
});
