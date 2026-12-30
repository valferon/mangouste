import { describe, expect, it } from "vitest";
import { isFolded, withFold, type Folds } from "./promptFolds";

const paused = { key: "paused", folded: true };
const today = { key: "today", folded: false };

describe("folds", () => {
  it("starts each section the way it asks to", () => {
    expect(isFolded({}, paused)).toBe(true);
    expect(isFolded({}, today)).toBe(false);
  });

  it("remembers what was changed, both ways", () => {
    const folds = withFold(withFold({}, paused, false), today, true);
    expect(isFolded(folds, paused)).toBe(false);
    expect(isFolded(folds, today)).toBe(true);
  });

  it("keeps nothing for a section back the way it started, so old repos do not pile up", () => {
    const folds: Folds = withFold({ other: true }, today, true);
    expect(withFold(folds, today, false)).toEqual({ other: true });
  });
});
