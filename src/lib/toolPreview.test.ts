import { describe, expect, it } from "vitest";
import { advanceToolPreview, clipForSpinner, startToolPreview } from "./toolPreview";

/** Feed a string in fragments of `size`, returning every preview produced. */
function feed(name: string, json: string, size: number): (string | null)[] {
  const scan = startToolPreview(name);
  const out: (string | null)[] = [];
  for (let i = 0; i < json.length; i += size) {
    out.push(advanceToolPreview(scan, json.slice(i, i + size)));
  }
  return out;
}

describe("advanceToolPreview", () => {
  it("finds the gist key however the fragments fall", () => {
    const json = '{"description": "List the files", "command": "ls -la"}';
    for (const size of [1, 3, 7, 1000]) {
      const out = feed("Bash", json, size);
      expect(out.at(-1)).toBe("List the files");
    }
  });

  it("grows the preview while the value is still open", () => {
    const scan = startToolPreview("Bash");
    expect(advanceToolPreview(scan, '{"command": "git ')).toBe("git");
    expect(advanceToolPreview(scan, "status")).toBe("git status");
    expect(advanceToolPreview(scan, ' --short"}')).toBe("git status --short");
    expect(scan.final).toBe(true);
  });

  it("stops reading, and stops keeping, once the value has closed", () => {
    const scan = startToolPreview("Read");
    advanceToolPreview(scan, '{"file_path": "/a/b.ts", "extra": "');
    const before = scan.json.length;
    // A megabyte of `content` after the gist is neither scanned nor retained.
    expect(advanceToolPreview(scan, "x".repeat(10_000))).toBe("/a/b.ts");
    expect(scan.json.length).toBe(before);
    expect(scan.preview).toBe("/a/b.ts");
  });

  it("stops reading once the value outgrows the spinner", () => {
    const scan = startToolPreview("Write");
    advanceToolPreview(scan, '{"path": "x", "prompt": "');
    // `path` comes first in the JSON, so it is the gist; the long prompt is
    // never walked.
    expect(scan.preview).toBe("x");
    const scan2 = startToolPreview("Task");
    advanceToolPreview(scan2, '{"prompt": "' + "word ".repeat(200));
    expect(scan2.final).toBe(true);
    const at = scan2.scanFrom;
    advanceToolPreview(scan2, "more ".repeat(1000));
    expect(scan2.scanFrom).toBe(at);
    expect(scan2.preview?.endsWith("…")).toBe(true);
  });

  it("decodes escapes and does not split a pair across fragments", () => {
    const scan = startToolPreview("Bash");
    advanceToolPreview(scan, '{"command": "echo \\');
    // The lone backslash waits for its partner rather than being parsed alone.
    expect(advanceToolPreview(scan, '"hi\\" there"}')).toBe('echo "hi" there');
  });

  it("returns null while no gist key has arrived", () => {
    const scan = startToolPreview("TodoWrite");
    expect(advanceToolPreview(scan, '{"todos": [{"content": "a"}')).toBeNull();
    expect(advanceToolPreview(scan, "]}")).toBeNull();
  });

  it("does not flicker to nothing on a whitespace-only prefix", () => {
    const scan = startToolPreview("Bash");
    expect(advanceToolPreview(scan, '{"command": "  \\n')).toBeNull();
    expect(advanceToolPreview(scan, 'ls"}')).toBe("ls");
  });
});

describe("clipForSpinner", () => {
  it("flattens whitespace and clips with an ellipsis", () => {
    expect(clipForSpinner("  a\n\tb  ")).toBe("a b");
    expect(clipForSpinner("x".repeat(100))).toBe(`${"x".repeat(70)}…`);
  });
});
