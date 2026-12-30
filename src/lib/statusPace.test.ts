import { describe, expect, it } from "vitest";
import { afterChange, nextPoll, POLL_MS, SETTLE_MS } from "./statusPace";

describe("nextPoll", () => {
  it("is the usual pace for a repo that answers at once", () => {
    expect(nextPoll({ endedAt: 1000, cost: 30 })).toBe(1000 + POLL_MS);
  });

  it("waits many times what a slow one takes", () => {
    expect(nextPoll({ endedAt: 1000, cost: 3000 })).toBe(1000 + 60_000);
  });
});

describe("afterChange", () => {
  const quick = { endedAt: 0, cost: 30 };

  it("answers a change once it has settled", () => {
    expect(afterChange(50_000, quick, 60_000)).toBe(50_000 + SETTLE_MS);
  });

  it("does not put off what is already due sooner", () => {
    // Writes closer together than the settling time would otherwise push the
    // next look back for as long as they went on.
    const first = afterChange(50_000, quick, 60_000);
    expect(afterChange(50_300, quick, first)).toBe(first);
  });

  it("holds a slow repo to a share of the time, however often it changes", () => {
    const slow = { endedAt: 100_000, cost: 3000 };
    expect(afterChange(100_010, slow, 160_000)).toBe(100_000 + 12_000);
    expect(afterChange(140_000, slow, 160_000)).toBe(140_000 + SETTLE_MS);
  });
});
