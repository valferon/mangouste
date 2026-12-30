import { describe, expect, it } from "vitest";
import { jsonEqual } from "./jsonEqual";

describe("jsonEqual", () => {
  it("treats structurally identical payloads as equal", () => {
    const a = { groups: [{ cwd: "/x", sessions: [{ id: "1", ms: 5, tags: ["a"] }] }] };
    const b = JSON.parse(JSON.stringify(a));
    expect(a).not.toBe(b);
    expect(jsonEqual(a, b)).toBe(true);
  });

  it("sees a changed leaf anywhere in the tree", () => {
    const a = { groups: [{ sessions: [{ id: "1", lastActivityMs: 5 }] }] };
    const b = { groups: [{ sessions: [{ id: "1", lastActivityMs: 6 }] }] };
    expect(jsonEqual(a, b)).toBe(false);
  });

  it("distinguishes a missing key from a null one", () => {
    expect(jsonEqual({ a: null }, {})).toBe(false);
    expect(jsonEqual({}, { a: undefined })).toBe(false);
  });

  it("does not confuse arrays with objects or lengths", () => {
    expect(jsonEqual([1, 2], { 0: 1, 1: 2 })).toBe(false);
    expect(jsonEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(jsonEqual([], [])).toBe(true);
  });

  it("handles primitives and null", () => {
    expect(jsonEqual(null, null)).toBe(true);
    expect(jsonEqual(null, {})).toBe(false);
    expect(jsonEqual("a", "a")).toBe(true);
    expect(jsonEqual(1, "1")).toBe(false);
  });
});
