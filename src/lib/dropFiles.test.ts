import { describe, expect, it } from "vitest";
import { insertMentions, isImagePath, mentionFor, partitionDrop } from "./dropFiles";

describe("isImagePath", () => {
  it("knows the formats an image block can carry", () => {
    for (const path of ["/a/shot.png", "/a/photo.JPG", "/a/p.jpeg", "/a/anim.gif", "/a/x.webp"]) {
      expect(isImagePath(path)).toBe(true);
    }
  });

  it("leaves everything else to a mention", () => {
    for (const path of ["/a/icon.svg", "/a/doc.pdf", "/a/png", "/a/src/", "/a/notes.md"]) {
      expect(isImagePath(path)).toBe(false);
    }
  });
});

describe("mentionFor", () => {
  it("names a file inside the session's folder relative to it", () => {
    expect(mentionFor("/home/val/repo/src/lib/ipc.ts", "/home/val/repo")).toBe("@src/lib/ipc.ts");
  });

  it("keeps the absolute path for a file outside it", () => {
    expect(mentionFor("/etc/hosts", "/home/val/repo")).toBe("@/etc/hosts");
  });

  it("escapes spaces the way the CLI reads them", () => {
    // The CLI's mention pattern is `@((?:[^\s\\]|\\ )+)`: a backslash-space
    // stays in the path, a bare space ends it.
    expect(mentionFor("/home/val/repo/My Docs/a b.md", "/home/val/repo")).toBe(
      "@My\\ Docs/a\\ b.md",
    );
  });

  it("marks a folder with a trailing slash", () => {
    expect(mentionFor("/home/val/repo/src/lib", "/home/val/repo", true)).toBe("@src/lib/");
    expect(mentionFor("/home/val/repo/src/lib/", "/home/val/repo", true)).toBe("@src/lib/");
  });
});

describe("insertMentions", () => {
  it("puts mentions at the caret with a space after", () => {
    expect(insertMentions("", 0, ["@a.ts"])).toEqual({ draft: "@a.ts ", caret: 6 });
  });

  it("separates them from a word the caret is touching", () => {
    expect(insertMentions("look at", 7, ["@a.ts", "@b.ts"])).toEqual({
      draft: "look at @a.ts @b.ts ",
      caret: 20,
    });
  });

  it("does not double a space that is already there", () => {
    expect(insertMentions("look at  please", 8, ["@a.ts"])).toEqual({
      draft: "look at @a.ts please",
      caret: 14,
    });
  });

  it("stops before a newline rather than skipping past it", () => {
    expect(insertMentions("foo\nbar", 3, ["@x"])).toEqual({ draft: "foo @x \nbar", caret: 7 });
  });

  it("leaves the draft alone when there is nothing to insert", () => {
    expect(insertMentions("hi", 1, [])).toEqual({ draft: "hi", caret: 1 });
  });

  it("clamps a caret past the end", () => {
    expect(insertMentions("hi", 99, ["@a.ts"])).toEqual({ draft: "hi @a.ts ", caret: 9 });
  });
});

describe("partitionDrop", () => {
  it("sends images to attachments and the rest to mentions, in drop order", () => {
    expect(
      partitionDrop(["/r/a.png", "/r/src", "/r/notes.md", "/r/b.jpg"], (path) =>
        path === "/r/src" ? "dir" : "file",
      ),
    ).toEqual({
      images: ["/r/a.png", "/r/b.jpg"],
      mentions: [
        { path: "/r/src", dir: true },
        { path: "/r/notes.md", dir: false },
      ],
    });
  });

  it("mentions a folder even when its name ends like an image", () => {
    expect(partitionDrop(["/r/assets.png"], () => "dir")).toEqual({
      images: [],
      mentions: [{ path: "/r/assets.png", dir: true }],
    });
  });

  it("drops what no longer exists", () => {
    expect(partitionDrop(["/r/gone.md"], () => null)).toEqual({ images: [], mentions: [] });
  });
});
