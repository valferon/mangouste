import { describe, expect, it } from "vitest";
import { PERMISSION_MODES, modeLabel, modeMeaning, nextMode } from "./permissionModes";

describe("modeLabel", () => {
  it("names every mode, and passes one it does not know through", () => {
    expect(PERMISSION_MODES.map(modeLabel)).toEqual(["Ask", "Accept edits", "Plan", "Bypass"]);
    expect(PERMISSION_MODES.every((mode) => modeMeaning(mode) !== "")).toBe(true);
    expect(modeLabel("dontAsk")).toBe("dontAsk");
    expect(modeMeaning("dontAsk")).toBe("");
  });
});

describe("nextMode", () => {
  it("goes round the modes that still ask", () => {
    expect(nextMode("default")).toBe("acceptEdits");
    expect(nextMode("acceptEdits")).toBe("plan");
    expect(nextMode("plan")).toBe("default");
  });

  it("leaves bypass without ever stepping into it", () => {
    expect(nextMode("bypassPermissions")).toBe("default");
    expect(PERMISSION_MODES.map(nextMode)).not.toContain("bypassPermissions");
  });
});
