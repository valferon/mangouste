import { beforeEach, describe, expect, it, vi } from "vitest";
import { readShared, updateShared } from "./sharedMap";

const clean = (raw: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
  );

/** Each test its own key: a refused write is remembered per key. */
let keys = 0;
let KEY = "";

function stub(refuse: () => boolean = () => false) {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refuse()) throw new DOMException("full", "QuotaExceededError");
      map.set(key, value);
    },
  });
  return map;
}

beforeEach(() => {
  keys += 1;
  KEY = `test.${keys}`;
});

describe("updateShared", () => {
  it("applies the change to what is stored, not to this window's older copy", () => {
    const store = stub();
    store.set(KEY, JSON.stringify({ theirs: 1 }));
    expect(updateShared(KEY, clean, {}, (stored) => ({ ...stored, mine: 2 }))).toEqual({
      theirs: 1,
      mine: 2,
    });
    expect(readShared(KEY, clean)).toEqual({ theirs: 1, mine: 2 });
  });

  it("returns the same object and writes nothing when there is no change", () => {
    const store = stub();
    const current = { a: 1 };
    expect(updateShared(KEY, clean, current, () => null)).toBe(current);
    expect(store.size).toBe(0);
  });

  it("keeps building on memory while the store refuses writes, then catches up", () => {
    // Read back from a store that took nothing, the first change would vanish
    // from the screen as soon as a second one was made.
    let full = true;
    stub(() => full);
    const one = updateShared(KEY, clean, {}, (stored) => ({ ...stored, a: 1 }));
    const two = updateShared(KEY, clean, one, (stored) => ({ ...stored, b: 2 }));
    expect(two).toEqual({ a: 1, b: 2 });
    full = false;
    updateShared(KEY, clean, two, (stored) => ({ ...stored, c: 3 }));
    expect(readShared(KEY, clean)).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("drops the entries its cleaner refuses, and survives a value that is no map", () => {
    const store = stub();
    store.set(KEY, JSON.stringify({ a: 1, b: "x" }));
    expect(readShared(KEY, clean)).toEqual({ a: 1 });
    store.set(KEY, "[1,2]");
    expect(readShared(KEY, clean)).toEqual({});
  });
});
