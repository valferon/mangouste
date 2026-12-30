import { describe, expect, it } from "vitest";
import { draftProblem, mergeEdit, saveEdit } from "./promptEdit";
import type { QuickPrompt, QuickPromptDraft } from "./quickPrompts";

const NOW = new Date("2026-11-16T09:00:00.000Z");
const PAST = "2026-11-16T08:00:00.000Z";
const LATER = "2026-11-17T08:00:00.000Z";

const draftOf = (over: Partial<QuickPromptDraft> = {}): QuickPromptDraft => ({
  label: "Morning",
  text: "check the queue",
  submit: true,
  newSession: true,
  project: "/r",
  schedule: null,
  at: LATER,
  session: null,
  origin: null,
  ...over,
});
const saved = (over: Partial<QuickPrompt> = {}): QuickPrompt => ({ id: "a", ...draftOf(), ...over });

describe("draftProblem", () => {
  it("has nothing against a prompt that can be saved", () => {
    expect(draftProblem(draftOf(), false, NOW)).toBeNull();
    expect(draftProblem(draftOf({ at: null, schedule: "0 9 * * *" }), false, NOW)).toBeNull();
    expect(draftProblem(draftOf({ at: null }), false, NOW)).toBeNull();
  });

  it("says what is missing", () => {
    expect(draftProblem(draftOf({ text: "  " }), false, NOW)).toMatch(/nothing to send/);
    expect(draftProblem(draftOf({ at: "" }), false, NOW)).toMatch(/day and time/);
    expect(draftProblem(draftOf({ at: null, schedule: " " }), false, NOW)).toMatch(/no schedule/);
    expect(draftProblem(draftOf({ at: null, schedule: "0 9" }), false, NOW)).toMatch(/schedule/);
  });

  it("takes a past time on a new prompt, and not on one that has run", () => {
    // New, it is a way to say "now". On one that left the list it is the time it
    // already ran at, and saving it would run it a second time.
    expect(draftProblem(draftOf({ at: PAST }), false, NOW)).toBeNull();
    expect(draftProblem(draftOf({ at: PAST }), true, NOW)).toMatch(/time has passed/);
    expect(draftProblem(draftOf({ at: LATER }), true, NOW)).toBeNull();
  });
});

describe("mergeEdit", () => {
  it("lays only what was changed here over what is saved now", () => {
    const opened = draftOf();
    const elsewhere = saved({ text: "check both queues", project: "/other" });
    expect(mergeEdit(opened, { ...opened, label: "Evening" }, elsewhere)).toMatchObject({
      label: "Evening",
      text: "check both queues",
      project: "/other",
    });
  });

  it("moves when it runs as one thing", () => {
    // Made a repeat here, and given another day over there: a prompt with both
    // would be neither.
    const opened = draftOf();
    const merged = mergeEdit(
      opened,
      { ...opened, at: null, schedule: "0 9 * * *" },
      saved({ at: "2026-11-20T08:00:00.000Z" }),
    );
    expect(merged).toMatchObject({ at: null, schedule: "0 9 * * *" });
  });

  it("drops a mode that was cleared here", () => {
    const opened = draftOf({ permissionMode: "plan" });
    const { permissionMode: _, ...cleared } = opened;
    expect(mergeEdit(opened, cleared, saved({ permissionMode: "plan" })).permissionMode).toBeUndefined();
  });

  it("leaves paused to the row", () => {
    const opened = draftOf();
    expect(mergeEdit(opened, { ...opened, text: "x" }, saved({ paused: true })).paused).toBe(true);
    const held = draftOf({ paused: true });
    expect(mergeEdit(held, { ...held, text: "x" }, saved()).paused).toBeUndefined();
  });
});

describe("saveEdit", () => {
  const edit = { id: "a", initial: draftOf() };

  it("updates the prompt where it is", () => {
    const next = saveEdit([saved(), saved({ id: "b" })], edit, draftOf({ text: "new" }), NOW, "n");
    expect(next?.map(({ id, text }) => [id, text])).toEqual([
      ["a", "new"],
      ["b", "check the queue"],
    ]);
  });

  it("adds a new one, and one that left the list meanwhile", () => {
    expect(saveEdit([], { ...edit, id: null }, draftOf(), NOW, "n")?.[0].id).toBe("n");
    expect(saveEdit([], edit, draftOf(), NOW, "n")?.[0].id).toBe("n");
  });

  it("refuses to put back a one-off that has run, at the time it ran", () => {
    expect(saveEdit([], edit, draftOf({ at: PAST }), NOW, "n")).toBeNull();
    // Still listed is still to run.
    expect(saveEdit([saved({ at: PAST })], edit, draftOf({ at: PAST }), NOW, "n")).toHaveLength(1);
  });

  it("refuses what cannot be saved at all", () => {
    expect(saveEdit([saved()], edit, draftOf({ text: "" }), NOW, "n")).toBeNull();
  });
});
