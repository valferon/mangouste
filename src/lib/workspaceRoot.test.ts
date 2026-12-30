import { describe, expect, it } from "vitest";
import { committedRoot } from "./workspaceRoot";

describe("committedRoot", () => {
  it("is the typed path, trimmed", () => {
    expect(committedRoot(" /home/me/code ", "/home/me/workspace")).toBe("/home/me/code");
  });

  it("is nothing when the path did not change, so nothing is rescanned", () => {
    expect(committedRoot("/home/me/workspace", "/home/me/workspace")).toBeNull();
    expect(committedRoot("/home/me/workspace ", "/home/me/workspace")).toBeNull();
  });

  it("is nothing for a cleared field, which goes back to the current root", () => {
    expect(committedRoot("", "/home/me/workspace")).toBeNull();
    expect(committedRoot("   ", "/home/me/workspace")).toBeNull();
  });
});
