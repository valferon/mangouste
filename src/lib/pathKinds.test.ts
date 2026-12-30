import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPathKinds, type PathKind } from "./pathKinds";

describe("createPathKinds", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A fetcher over a fixed disk that records each batch it was asked for. */
  function fakeDisk(disk: Record<string, PathKind>) {
    const batches: string[][] = [];
    const fetcher = async (paths: string[]) => {
      batches.push([...paths]);
      return paths.map((path) => disk[path] ?? null);
    };
    return { batches, fetcher };
  }

  it("answers unknown until the batch lands, then from cache", async () => {
    const { batches, fetcher } = fakeDisk({ "/r/a.ts": "file", "/r/src": "dir" });
    const kinds = createPathKinds(fetcher, { delayMs: 20 });
    expect(kinds.get("/r/a.ts")).toBeUndefined();
    kinds.request(["/r/a.ts", "/r/src", "/r/missing"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/r/a.ts")).toBe("file");
    expect(kinds.get("/r/src")).toBe("dir");
    expect(kinds.get("/r/missing")).toBeNull();
    kinds.request(["/r/a.ts"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(batches).toEqual([["/r/a.ts", "/r/src", "/r/missing"]]);
  });

  it("folds requests from many renders into one batch, without repeats", async () => {
    const { batches, fetcher } = fakeDisk({});
    const kinds = createPathKinds(fetcher, { delayMs: 20 });
    kinds.request(["/a", "/b"]);
    kinds.request(["/b", "/c"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(batches).toEqual([["/a", "/b", "/c"]]);
  });

  it("tells a path's subscribers when its answer lands, and nobody else", async () => {
    const { fetcher } = fakeDisk({ "/a": "file" });
    const kinds = createPathKinds(fetcher, { delayMs: 20 });
    const seenA: (PathKind | null | undefined)[] = [];
    const seenB: (PathKind | null | undefined)[] = [];
    const offA = kinds.subscribe("/a", () => seenA.push(kinds.get("/a")));
    kinds.subscribe("/b", () => seenB.push(kinds.get("/b")));
    kinds.request(["/a"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(seenA).toEqual(["file"]);
    expect(seenB).toEqual([]);
    offA();
    kinds.request(["/b"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(seenA).toEqual(["file"]);
    expect(seenB).toEqual([null]);
  });

  it("forgets misses on demand and tells the links showing them", async () => {
    const disk: Record<string, PathKind> = { "/a": "file" };
    const { batches, fetcher } = fakeDisk(disk);
    const kinds = createPathKinds(fetcher, { delayMs: 20, missTtlMs: 60_000 });
    kinds.request(["/a", "/new.ts"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/new.ts")).toBeNull();
    const woken = vi.fn();
    kinds.subscribe("/new.ts", woken);
    kinds.subscribe("/a", woken);
    disk["/new.ts"] = "file";
    kinds.forgetMisses();
    expect(woken).toHaveBeenCalledTimes(1);
    expect(kinds.get("/new.ts")).toBeUndefined();
    expect(kinds.get("/a")).toBe("file");
    kinds.request(["/new.ts"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/new.ts")).toBe("file");
    expect(batches).toEqual([["/a", "/new.ts"], ["/new.ts"]]);
  });

  it("lets the oldest answers go past the cap, except those being watched", async () => {
    const { fetcher } = fakeDisk({});
    const kinds = createPathKinds(fetcher, { delayMs: 20, maxEntries: 2 });
    kinds.subscribe("/watched", () => {});
    kinds.request(["/watched", "/old"]);
    await vi.advanceTimersByTimeAsync(20);
    kinds.request(["/new1", "/new2"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/watched")).toBeNull();
    expect(kinds.get("/old")).toBeUndefined();
    expect(kinds.get("/new2")).toBeNull();
  });

  it("asks again about a missing path once its answer is stale", async () => {
    // Claude names a file a moment before or after it writes it; a miss must
    // not stick for the life of the app.
    const disk: Record<string, PathKind> = {};
    const { batches, fetcher } = fakeDisk(disk);
    const kinds = createPathKinds(fetcher, { delayMs: 20, missTtlMs: 1000 });
    kinds.request(["/new.ts"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/new.ts")).toBeNull();
    disk["/new.ts"] = "file";
    kinds.request(["/new.ts"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(batches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    kinds.request(["/new.ts"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/new.ts")).toBe("file");
  });

  it("splits a huge request into batches the backend accepts", async () => {
    const { batches, fetcher } = fakeDisk({});
    const kinds = createPathKinds(fetcher, { delayMs: 20, maxBatch: 2 });
    kinds.request(["/a", "/b", "/c", "/d", "/e"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(batches).toEqual([["/a", "/b"], ["/c", "/d"], ["/e"]]);
  });

  it("forgets a failed batch so it can be asked again", async () => {
    let fail = true;
    const kinds = createPathKinds(
      async (paths) => {
        if (fail) throw new Error("ipc down");
        return paths.map(() => "file" as const);
      },
      { delayMs: 20 },
    );
    kinds.request(["/a"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/a")).toBeUndefined();
    fail = false;
    kinds.request(["/a"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(kinds.get("/a")).toBe("file");
  });
});
