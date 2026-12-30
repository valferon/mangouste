import { describe, expect, it } from "vitest";
import capabilities from "../../src-tauri/capabilities/default.json";
import { closeDecision, PROMPT_DRAFT, saveAll, unsavedName } from "./closeGuard";

describe("closeDecision", () => {
  it("lets a window with nothing unsaved close", () => {
    expect(closeDecision({})).toEqual({ close: true });
    expect(closeDecision({ "/r/a.ts": false })).toEqual({ close: true });
  });

  it("holds one with unsaved edits, and names every file", () => {
    expect(closeDecision({ "/r/a.ts": true, "/r/b.ts": false, "/r/c.ts": true })).toEqual({
      close: false,
      files: ["/r/a.ts", "/r/c.ts"],
    });
  });

  it("holds a window over a prompt draft as over a file", () => {
    expect(closeDecision({ [PROMPT_DRAFT]: true })).toEqual({ close: false, files: [PROMPT_DRAFT] });
  });
});

describe("unsavedName", () => {
  it("is the file's name, or what the draft is", () => {
    expect(unsavedName("/r/src/a.ts")).toBe("a.ts");
    expect(unsavedName(PROMPT_DRAFT)).toBe("Prompt");
  });
});

describe("saveAll", () => {
  it("writes every file and reports none left", async () => {
    const saved: string[] = [];
    const save = (path: string) => async () => {
      saved.push(path);
      return true;
    };
    expect(await saveAll(["/a", "/b"], save)).toEqual([]);
    expect(saved).toEqual(["/a", "/b"]);
  });

  it("reports the ones that did not land, and still saves the rest", async () => {
    const saved: string[] = [];
    const savers: Record<string, () => Promise<boolean>> = {
      "/conflict": async () => false,
      "/broken": async () => {
        throw new Error("disk full");
      },
      "/fine": async () => {
        saved.push("/fine");
        return true;
      },
    };
    const left = await saveAll(["/conflict", "/broken", "/gone", "/fine"], (path) => savers[path]);
    expect(left).toEqual(["/conflict", "/broken", "/gone"]);
    expect(saved).toEqual(["/fine"]);
  });
});

/**
 * Once a close listener exists, Tauri refuses the native close and leaves the
 * window to `destroy()`. Without this grant no window with unsaved edits in it
 * could be closed at all.
 */
describe("the window capability", () => {
  it("lets the app finish a close it held", () => {
    expect(capabilities.permissions).toContain("core:window:allow-destroy");
    expect(capabilities.permissions).toContain("core:window:allow-close");
  });
});
