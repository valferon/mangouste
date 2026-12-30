import { describe, expect, it } from "vitest";
import { linkify, parsePathRef, type LinkSegment } from "./linkify";

/** The segments that are not plain text, which is what most cases are about. */
const links = (text: string) => linkify(text).filter((segment) => segment.kind !== "text");

/** The whole text back, so no case can drop or duplicate a character. */
const joined = (segments: LinkSegment[]) => segments.map((segment) => segment.text).join("");

describe("linkify", () => {
  it("leaves text with nothing in it as one segment", () => {
    expect(linkify("nothing to see here")).toEqual([{ kind: "text", text: "nothing to see here" }]);
    expect(linkify("")).toEqual([]);
  });

  it("finds a URL and leaves the sentence's full stop outside it", () => {
    const segments = linkify("PR is up: https://github.com/valferon/mangouste/pull/12.");
    expect(segments).toEqual([
      { kind: "text", text: "PR is up: " },
      {
        kind: "url",
        text: "https://github.com/valferon/mangouste/pull/12",
        href: "https://github.com/valferon/mangouste/pull/12",
      },
      { kind: "text", text: "." },
    ]);
  });

  it("keeps a URL's own balanced parentheses and drops the enclosing one", () => {
    expect(links("(see https://en.wikipedia.org/wiki/Mongoose_(genus))")).toEqual([
      {
        kind: "url",
        text: "https://en.wikipedia.org/wiki/Mongoose_(genus)",
        href: "https://en.wikipedia.org/wiki/Mongoose_(genus)",
      },
    ]);
    expect(links("(docs at https://tauri.app/start)")).toEqual([
      { kind: "url", text: "https://tauri.app/start", href: "https://tauri.app/start" },
    ]);
  });

  it("does not look for paths inside a URL", () => {
    expect(links("https://raw.githubusercontent.com/a/b/main/scripts/install.sh")).toHaveLength(1);
  });

  it("reads a file URL as the path it names", () => {
    expect(links("open file:///home/val/notes/todo.md")).toEqual([
      {
        kind: "path",
        text: "file:///home/val/notes/todo.md",
        path: "/home/val/notes/todo.md",
        line: null,
        column: null,
      },
    ]);
  });

  it("finds absolute, home, dot-relative and repo-relative paths", () => {
    const found = links(
      "edited /home/val/x/y.ts, ~/notes/todo.md, ./scripts/build.sh, ../other/a.rs and src/lib/paths.ts",
    ).map((segment) => (segment.kind === "path" ? segment.path : segment.text));
    expect(found).toEqual([
      "/home/val/x/y.ts",
      "~/notes/todo.md",
      "./scripts/build.sh",
      "../other/a.rs",
      "src/lib/paths.ts",
    ]);
  });

  it("reads a line and column suffix", () => {
    expect(links("failed at src/lib/paths.ts:42:7, see above")).toEqual([
      { kind: "path", text: "src/lib/paths.ts:42:7", path: "src/lib/paths.ts", line: 42, column: 7 },
    ]);
  });

  it("reads grep's path:line:text without taking the text as a column", () => {
    const segments = linkify("src/App.tsx:3626:  onPhase={setPhase}");
    expect(segments[0]).toEqual({
      kind: "path",
      text: "src/App.tsx:3626",
      path: "src/App.tsx",
      line: 3626,
      column: null,
    });
    expect(joined(segments)).toBe("src/App.tsx:3626:  onPhase={setPhase}");
  });

  it("reads a GitHub line anchor and keeps a range in the link", () => {
    expect(links("src/a.ts#L10-L20")).toEqual([
      { kind: "path", text: "src/a.ts#L10-L20", path: "src/a.ts", line: 10, column: null },
    ]);
    expect(links("src/a.ts:10-20")).toEqual([
      { kind: "path", text: "src/a.ts:10-20", path: "src/a.ts", line: 10, column: null },
    ]);
  });

  it("reads tsc's parenthesised position", () => {
    // What `tsc` prints when its output is piped: `src/App.tsx(12,5): error`.
    expect(links("src/App.tsx(12,5): error TS2322: no")).toEqual([
      { kind: "path", text: "src/App.tsx(12,5)", path: "src/App.tsx", line: 12, column: 5 },
    ]);
    expect(links("vite.config.ts(12,5): error TS2322: no")).toEqual([
      { kind: "path", text: "vite.config.ts(12,5)", path: "vite.config.ts", line: 12, column: 5 },
    ]);
    // One number is a call's argument, not a position.
    expect(linkify("foo.bar(1)")).toEqual([{ kind: "text", text: "foo.bar(1)" }]);
  });

  it("finds a bare file name with an extension", () => {
    expect(links("update README.md and package.json.")).toEqual([
      { kind: "path", text: "README.md", path: "README.md", line: null, column: null },
      { kind: "path", text: "package.json", path: "package.json", line: null, column: null },
    ]);
  });

  it("skips what only looks like a file name", () => {
    // Versions, abbreviations, numbers, a method call, an e-mail domain.
    expect(links("v1.2.3, e.g. and i.e. 3.14 obj.method() you@example.com")).toEqual([]);
  });

  it("keeps a trailing slash on a directory and drops a trailing colon", () => {
    expect(links("files in src/lib/: src/a.ts:")).toEqual([
      { kind: "path", text: "src/lib/", path: "src/lib/", line: null, column: null },
      { kind: "path", text: "src/a.ts", path: "src/a.ts", line: null, column: null },
    ]);
  });

  it("leaves an @ mention's sigil outside the path", () => {
    const segments = linkify("look at @src/lib/ipc.ts please");
    expect(segments).toEqual([
      { kind: "text", text: "look at @" },
      { kind: "path", text: "src/lib/ipc.ts", path: "src/lib/ipc.ts", line: null, column: null },
      { kind: "text", text: " please" },
    ]);
  });

  it("finds a path inside quotes and after an equals sign", () => {
    expect(links('"src/a.ts" --config=/etc/app/conf.toml').map((s) => s.text)).toEqual([
      "src/a.ts",
      "/etc/app/conf.toml",
    ]);
  });

  it("keeps scoped package paths whole", () => {
    expect(links("node_modules/@xterm/xterm/css/xterm.css")[0]).toMatchObject({
      path: "node_modules/@xterm/xterm/css/xterm.css",
    });
  });

  it("never loses or repeats a character", () => {
    const text =
      "a (https://x.io/a_(b)) b src/a.ts:1:2, c ~/x/y. d file:///tmp/z.txt e @p/q.md f README.md.";
    expect(joined(linkify(text))).toBe(text);
  });

  it("trims a URL buried in closers or underscores in linear time", () => {
    const closers = `https://x.io/a${")".repeat(50_000)}`;
    const underscores = `https://x.io/${"_".repeat(50_000)}b`;
    const started = performance.now();
    expect(linkify(closers)[0]).toEqual({ kind: "url", text: "https://x.io/a", href: "https://x.io/a" });
    expect(linkify(underscores)[0].kind).toBe("url");
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("reads a long run of dots in linear time, as a test runner's progress line", () => {
    const progress = `${".".repeat(60_000)}F`;
    const started = performance.now();
    expect(linkify(progress)).toEqual([{ kind: "text", text: progress }]);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("hands every trailing dot back to the sentence", () => {
    expect(linkify("see README.md..")).toEqual([
      { kind: "text", text: "see " },
      { kind: "path", text: "README.md", path: "README.md", line: null, column: null },
      { kind: "text", text: ".." },
    ]);
  });

  it("ends a URL at a backslash, as in JSON-escaped output", () => {
    expect(links(String.raw`"msg": "see https://errors.pydantic.dev/2.14/v/missing\nnext"`)).toEqual([
      {
        kind: "url",
        text: "https://errors.pydantic.dev/2.14/v/missing",
        href: "https://errors.pydantic.dev/2.14/v/missing",
      },
    ]);
  });

  it("keeps a non-ASCII file name whole", () => {
    const pathsIn = (text: string) =>
      links(text).map((segment) => (segment.kind === "path" ? segment.path : null));
    expect(pathsIn("see src/lib/émoji.ts and /home/u/proj/中文.md")).toEqual([
      "src/lib/émoji.ts",
      "/home/u/proj/中文.md",
    ]);
    expect(pathsIn("open Ünïcode.ts now")).toEqual(["Ünïcode.ts"]);
  });

  it("reads a line fragment off a file URL", () => {
    expect(linkify("at file:///tmp/a%20b.ts#L12 ok")[1]).toEqual({
      kind: "path",
      text: "file:///tmp/a%20b.ts#L12",
      path: "/tmp/a b.ts",
      line: 12,
      column: null,
    });
  });

  it("stops looking past the limit and returns the rest as text", () => {
    const text = `${"x".repeat(50)} src/a.ts`;
    const segments = linkify(text, 20);
    expect(segments.every((segment) => segment.kind === "text")).toBe(true);
    expect(joined(segments)).toBe(text);
  });
});

describe("parsePathRef", () => {
  it("reads a whole inline-code span as a path with its line", () => {
    expect(parsePathRef("src/lib/paths.ts:42")).toEqual({ path: "src/lib/paths.ts", line: 42, column: null });
    expect(parsePathRef("README.md")).toEqual({ path: "README.md", line: null, column: null });
    expect(parsePathRef("/etc/hosts")).toEqual({ path: "/etc/hosts", line: null, column: null });
  });

  it("refuses commands, words and hashes", () => {
    expect(parsePathRef("cat /x/y")).toBeNull();
    expect(parsePathRef("useState")).toBeNull();
    expect(parsePathRef("94d08e0")).toBeNull();
    expect(parsePathRef("obj.method()")).toBeNull();
  });
});
