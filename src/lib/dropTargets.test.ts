import { describe, expect, it, vi } from "vitest";
import { createDropRegistry, splitDrop, toPagePoint } from "./dropTargets";

function target() {
  return { drop: vi.fn<(paths: string[]) => void>(), hover: vi.fn<(over: boolean) => void>() };
}

describe("createDropRegistry", () => {
  it("delivers a drop to the target under the pointer", () => {
    const registry = createDropRegistry();
    const a = target();
    const b = target();
    registry.register("a", a);
    registry.register("b", b);
    expect(registry.dropOn("b", ["/x.png"])).toBe(true);
    expect(b.drop).toHaveBeenCalledWith(["/x.png"]);
    expect(a.drop).not.toHaveBeenCalled();
  });

  it("refuses a drop on nothing, on an unknown id, or with no paths", () => {
    const registry = createDropRegistry();
    const a = target();
    registry.register("a", a);
    expect(registry.dropOn(null, ["/x"])).toBe(false);
    expect(registry.dropOn("gone", ["/x"])).toBe(false);
    expect(registry.dropOn("a", [])).toBe(false);
    expect(a.drop).not.toHaveBeenCalled();
  });

  it("moves the hover between targets and tells both", () => {
    const registry = createDropRegistry();
    const a = target();
    const b = target();
    registry.register("a", a);
    registry.register("b", b);
    registry.hoverOn("a");
    registry.hoverOn("a");
    expect(a.hover.mock.calls).toEqual([[true]]);
    registry.hoverOn("b");
    expect(a.hover.mock.calls).toEqual([[true], [false]]);
    expect(b.hover.mock.calls).toEqual([[true]]);
    registry.hoverOn(null);
    expect(b.hover.mock.calls).toEqual([[true], [false]]);
  });

  it("clears the hover when the drop lands", () => {
    const registry = createDropRegistry();
    const a = target();
    registry.register("a", a);
    registry.hoverOn("a");
    registry.dropOn("a", ["/x"]);
    expect(a.hover.mock.calls).toEqual([[true], [false]]);
  });

  it("forgets a target on unregister, but not a newer one under the same id", () => {
    const registry = createDropRegistry();
    const first = target();
    const second = target();
    const off = registry.register("a", first);
    registry.register("a", second);
    off();
    registry.dropOn("a", ["/x"]);
    expect(second.drop).toHaveBeenCalled();
    expect(first.drop).not.toHaveBeenCalled();
  });

  it("ignores a hover on an unregistered id", () => {
    const registry = createDropRegistry();
    const a = target();
    const off = registry.register("a", a);
    registry.hoverOn("a");
    off();
    registry.hoverOn("a");
    expect(a.hover.mock.calls).toEqual([[true]]);
  });
});

describe("toPagePoint", () => {
  it("divides by the webview zoom only, since the OS point is already logical", () => {
    const zoomed = toPagePoint(220, 110, 1.1);
    expect(zoomed.x).toBeCloseTo(200);
    expect(zoomed.y).toBeCloseTo(100);
    expect(toPagePoint(300, 150, 1)).toEqual({ x: 300, y: 150 });
  });

  it("treats a zero or negative zoom as none", () => {
    expect(toPagePoint(40, 20, 0)).toEqual({ x: 40, y: 20 });
  });
});

/**
 * On Linux every text/uri-list entry arrives in `paths`, so a link dragged out
 * of a browser drew the file outline and then vanished on release.
 */
describe("splitDrop", () => {
  it("keeps files and links apart, in drop order", () => {
    expect(splitDrop(["/r/a.png", "https://example.com/x", "/r/src", "http://b.test/"])).toEqual({
      files: ["/r/a.png", "/r/src"],
      links: ["https://example.com/x", "http://b.test/"],
    });
  });

  it("finds no file in a link on its own", () => {
    expect(splitDrop(["https://example.com/x"])).toEqual({
      files: [],
      links: ["https://example.com/x"],
    });
  });

  it("knows a Windows path, by drive or by share", () => {
    const files = ["C:\\Users\\u\\a.png", "d:/work/b.md", "\\\\host\\share\\c.txt"];
    expect(splitDrop(files)).toEqual({ files, links: [] });
  });

  it("ignores what is neither", () => {
    expect(splitDrop(["about:blank", "mailto:a@b.test", "a/b.ts", ""])).toEqual({
      files: [],
      links: [],
    });
  });
});
