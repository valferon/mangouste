import { describe, expect, it } from "vitest";

import { coalesceLoads } from "./coalesceLoads";

/** A read answered by hand, so a test decides what overlaps what. */
function slowRead() {
  const waiting: { resolve: (value: string) => void; reject: (error: unknown) => void }[] = [];
  const read = () =>
    new Promise<string>((resolve, reject) => {
      waiting.push({ resolve, reject });
    });
  return { read, waiting };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("coalesceLoads", () => {
  it("answers any number of pings during a slow load with one more", async () => {
    const { read, waiting } = slowRead();
    const seen: string[] = [];
    const loads = coalesceLoads(read, (value) => seen.push(value), () => {});

    loads.request();
    loads.request();
    loads.request();
    expect(waiting).toHaveLength(1);

    waiting[0].resolve("first");
    await settle();
    expect(seen).toEqual(["first"]);
    expect(waiting).toHaveLength(2);

    waiting[1].resolve("second");
    await settle();
    expect(seen).toEqual(["first", "second"]);
    expect(waiting).toHaveLength(2);
  });

  it("loads again when asked after the last one finished", async () => {
    const { read, waiting } = slowRead();
    const loads = coalesceLoads(read, () => {}, () => {});
    loads.request();
    waiting[0].resolve("first");
    await settle();
    loads.request();
    expect(waiting).toHaveLength(2);
  });

  it("drops an answer that lands after it was cancelled, and the load behind it", async () => {
    const { read, waiting } = slowRead();
    const seen: string[] = [];
    const failed: unknown[] = [];
    const loads = coalesceLoads(read, (value) => seen.push(value), (error) => failed.push(error));
    loads.request();
    loads.request();
    loads.cancel();
    waiting[0].resolve("the last session's");
    await settle();
    loads.request();
    expect(seen).toEqual([]);
    expect(failed).toEqual([]);
    expect(waiting).toHaveLength(1);
  });

  it("reports a failure and keeps going", async () => {
    const { read, waiting } = slowRead();
    const seen: string[] = [];
    const failed: unknown[] = [];
    const loads = coalesceLoads(read, (value) => seen.push(value), (error) => failed.push(error));
    loads.request();
    loads.request();
    waiting[0].reject("no such repo");
    await settle();
    expect(failed).toEqual(["no such repo"]);
    waiting[1].resolve("back");
    await settle();
    expect(seen).toEqual(["back"]);
  });
});
