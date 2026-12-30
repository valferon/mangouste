import { describe, expect, it } from "vitest";
import { keepIfSame, trimItems } from "./trimItems";

type Item = { kind: string; key: string; decided?: string | null };

const rows = (kind: string, count: number, from = 0): Item[] =>
  Array.from({ length: count }, (_, index) => ({ kind, key: `${kind}-${from + index}` }));

const count = (items: Item[], kind: string) => items.filter((item) => item.kind === kind).length;

const BUDGET = { main: 1500, subagent: 750 };

describe("trimItems", () => {
  it("returns the same list while both budgets hold", () => {
    const items = [...rows("assistant", 1500), ...rows("subagent", 750)];
    expect(trimItems(items, BUDGET)).toBe(items);
  });

  it("1500 subagent items evict no conversation row", () => {
    const talk = rows("assistant", 1340);
    const trimmed = trimItems([...talk, ...rows("subagent", 1500)], BUDGET);
    expect(trimmed.filter((item) => item.kind === "assistant")).toEqual(talk);
    expect(count(trimmed, "subagent")).toBe(750);
  });

  it("drops the oldest of each kind and keeps the order", () => {
    const items = [
      ...rows("subagent", 2),
      ...rows("user", 2),
      ...rows("subagent", 2, 2),
      ...rows("user", 2, 2),
    ];
    expect(trimItems(items, { main: 3, subagent: 1 }).map((item) => item.key)).toEqual([
      "user-1",
      "subagent-3",
      "user-2",
      "user-3",
    ]);
  });

  it("an undecided permission survives any overflow", () => {
    const ask: Item = { kind: "permission", key: "ask", decided: null };
    const trimmed = trimItems(
      [ask, ...rows("subagent", 3000), ...rows("assistant", 3000)],
      BUDGET,
    );
    expect(trimmed[0]).toBe(ask);
    expect(trimmed).toHaveLength(1500 + 750);
    // More open asks than the budget: all of them stay, over the cap.
    const asks = rows("permission", 5).map((item) => ({ ...item, decided: null }));
    expect(trimItems(asks, { main: 2, subagent: 0 })).toEqual(asks);
  });

  it("an answered permission is a row like any other", () => {
    const items = [{ kind: "permission", key: "ask", decided: "allow" }, ...rows("user", 2)];
    expect(trimItems(items, { main: 2, subagent: 0 }).map((item) => item.key)).toEqual([
      "user-0",
      "user-1",
    ]);
  });
});

describe("keepIfSame", () => {
  it("answers with the old list when it holds the same items", () => {
    const before = rows("user", 3);
    expect(keepIfSame(before, [...before])).toBe(before);
  });

  it("answers with the new list when an item was added, removed or replaced", () => {
    const before = rows("user", 3);
    for (const next of [
      [...before, ...rows("user", 1, 3)],
      before.slice(1),
      [before[0], { ...before[1] }, before[2]],
    ]) {
      expect(keepIfSame(before, next)).toBe(next);
    }
  });
});
