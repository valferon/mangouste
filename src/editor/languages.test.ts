import { describe, expect, it } from "vitest";
import { describeLanguage, loadLanguage, suggestsWhileTyping } from "./languages";

describe("describeLanguage", () => {
  it.each([
    ["/repo/src/App.tsx", "TSX"],
    ["/repo/src/lib/cron.ts", "TypeScript"],
    ["/repo/src-tauri/src/git.rs", "Rust"],
    ["/repo/values.yaml", "YAML"],
    ["/repo/Dockerfile", "Dockerfile"],
    ["/repo/Containerfile", "Dockerfile"],
    ["/repo/Cargo.lock", "TOML"],
    ["/repo/.env", "Properties files"],
    ["/repo/.env.local", "Properties files"],
    ["/repo/tsconfig.jsonc", "JSON"],
    ["/repo/.gitignore", "Properties files"],
    ["/repo/main.tf", "Properties files"],
    ["/repo/run.sh", "Shell"],
  ])("reads %s as %s", (path, language) => {
    expect(describeLanguage(path)?.name).toBe(language);
  });

  it("leaves a name that says nothing plain", () => {
    expect(describeLanguage("/repo/LICENSE")).toBeNull();
    expect(describeLanguage("/repo/notes.unheardof")).toBeNull();
  });
});

describe("suggestsWhileTyping", () => {
  it("is on for code and off for prose", () => {
    expect(suggestsWhileTyping("/repo/a.ts")).toBe(true);
    expect(suggestsWhileTyping("/repo/README.md")).toBe(false);
    expect(suggestsWhileTyping("/repo/LICENSE")).toBe(false);
  });
});

describe("loadLanguage", () => {
  it("loads the grammar behind the name", async () => {
    const support = await loadLanguage("/repo/a.ts");
    expect(support?.language.name).toBe("typescript");
  });

  it("answers null for a plain file", async () => {
    expect(await loadLanguage("/repo/LICENSE")).toBeNull();
  });
});
