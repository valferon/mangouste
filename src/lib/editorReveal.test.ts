import { describe, expect, it } from "vitest";
import { consumeReveal } from "./editorReveal";

describe("consumeReveal", () => {
  const jump = { path: "/r/notes.md", nonce: 3 };

  it("drops the jump the editor acted on, so reopening the file does not repeat it", () => {
    expect(consumeReveal(jump, 3)).toBeNull();
  });

  it("keeps a newer jump made while the older one was landing", () => {
    expect(consumeReveal(jump, 2)).toBe(jump);
  });

  it("has nothing to do when there is no jump", () => {
    expect(consumeReveal(null, 3)).toBeNull();
  });
});
