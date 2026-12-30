import { describe, expect, it } from "vitest";
import { msToNextSecond, SPINNER_MS } from "./activityTicks";

describe("the activity line's timers", () => {
  it("turns the spinner no faster than four times a second", () => {
    // Every turn repaints the log's tail; 90 ms cost a sixth of a core on a long one.
    expect(SPINNER_MS).toBeGreaterThanOrEqual(250);
    expect(SPINNER_MS).toBeLessThanOrEqual(500);
  });

  it("waits for the elapsed time to reach its next whole second", () => {
    expect(msToNextSecond(10_000, 10_000)).toBe(1000);
    expect(msToNextSecond(10_250, 10_000)).toBe(750);
    expect(msToNextSecond(11_999, 10_000)).toBe(1);
  });

  it("shows every second however late each timer fires", () => {
    const startedAt = 1_234;
    const seen: number[] = [];
    let now = startedAt + 137;
    while (seen.length < 60) {
      now += msToNextSecond(now, startedAt) + (seen.length % 40);
      seen.push(Math.floor((now - startedAt) / 1000));
    }
    expect(seen).toEqual(seen.map((_, index) => index + 1));
  });

  it("ticks once a second with no start to count from, or one still ahead", () => {
    expect(msToNextSecond(10_250, null)).toBe(1000);
    expect(msToNextSecond(10_000, 10_250)).toBe(250);
  });
});
