import { describe, expect, it } from "vitest";
import { wrapTab } from "./useDialogFocus";

describe("wrapTab", () => {
  it("leaves the middle of the dialog to the browser", () => {
    expect(wrapTab(1, 3, false)).toBeNull();
    expect(wrapTab(1, 3, true)).toBeNull();
  });

  it("goes round at both ends", () => {
    expect(wrapTab(2, 3, false)).toBe(0);
    expect(wrapTab(0, 3, true)).toBe(2);
  });

  it("brings stray focus back in at the end Tab was heading for", () => {
    expect(wrapTab(-1, 3, false)).toBe(0);
    expect(wrapTab(-1, 3, true)).toBe(2);
  });

  it("has nowhere to go in a dialog with no controls", () => {
    expect(wrapTab(-1, 0, false)).toBeNull();
  });
});
