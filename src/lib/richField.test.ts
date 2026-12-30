import { describe, expect, it } from "vitest";
import { registerRichField, richFieldAt, type RichField } from "./richField";

/** Enough of an element for the registry: attributes, and a walk upwards. */
class FakeElement {
  private attributes = new Set<string>();
  constructor(
    private tag: string,
    private parent: FakeElement | null = null,
  ) {}
  setAttribute(name: string) {
    this.attributes.add(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  closest(selector: string): FakeElement | null {
    const hit = selector
      .split(",")
      .map((part) => part.trim())
      .some((part) =>
        part.startsWith("[") ? this.attributes.has(part.slice(1, -1)) : part === this.tag,
      );
    return hit ? this : (this.parent?.closest(selector) ?? null);
  }
}

const field = { selection: () => "picked" } as unknown as RichField;
const asElement = (element: FakeElement) => element as unknown as HTMLElement;

describe("richFieldAt", () => {
  it("finds the editor from anything inside it", () => {
    const root = new FakeElement("div");
    const line = new FakeElement("span", new FakeElement("div", root));
    registerRichField(asElement(root), field);
    expect(richFieldAt(asElement(line))?.selection()).toBe("picked");
  });

  it("leaves an input in the editor's own chrome to answer for itself", () => {
    const root = new FakeElement("div");
    registerRichField(asElement(root), field);
    expect(richFieldAt(asElement(new FakeElement("input", root)))).toBeNull();
  });

  it("forgets an editor that was taken down", () => {
    const root = new FakeElement("div");
    registerRichField(asElement(root), field)();
    expect(richFieldAt(asElement(root))).toBeNull();
  });

  it("answers null for a target that is no element", () => {
    expect(richFieldAt(null)).toBeNull();
    expect(richFieldAt({} as EventTarget)).toBeNull();
  });
});
