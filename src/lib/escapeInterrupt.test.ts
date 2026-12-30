import { describe, expect, it } from "vitest";
import { escapeInterrupts } from "./escapeInterrupt";

const press = { defaultPrevented: false, editable: false, insidePane: false };

describe("escapeInterrupts", () => {
  it("interrupts from the composer, and with focus on nothing editable", () => {
    expect(escapeInterrupts({ ...press, editable: true, insidePane: true })).toBe(true);
    expect(escapeInterrupts(press)).toBe(true);
    expect(escapeInterrupts({ ...press, insidePane: true })).toBe(true);
  });

  /**
   * Renaming a tab, a thread or an account while the front session worked:
   * Escape closed the rename and cut the turn off with it.
   */
  it("leaves the turn alone when the key was typed in a field outside the pane", () => {
    expect(escapeInterrupts({ ...press, editable: true })).toBe(false);
  });

  it("leaves a key somebody already handled alone, wherever it was pressed", () => {
    expect(escapeInterrupts({ defaultPrevented: true, editable: true, insidePane: true })).toBe(false);
    expect(escapeInterrupts({ ...press, defaultPrevented: true })).toBe(false);
  });
});
