import { describe, expect, it } from "vitest";
import { shareGlyphClock } from "./glyphClock";

/** An element as far as the clock can see: something with animations on it. */
class Glyph extends EventTarget {
  constructor(private readonly animations: { startTime: number; effect: unknown }[]) {
    super();
  }
  getAnimations() {
    return this.animations;
  }
  start() {
    this.dispatchEvent(new Event("animationstart"));
  }
}

const animation = (
  iterations: number,
  startTime: number,
  animationName = "glyph-ring",
  duration: number | string = 800,
) => ({
  animationName,
  startTime,
  effect: { getTiming: () => ({ iterations, duration }) },
});

describe("shareGlyphClock", () => {
  it("counts loops that started apart from the same zero", () => {
    const rings = [animation(Infinity, 1200), animation(Infinity, 1733, "pulse")];
    const glyph = new Glyph(rings);
    shareGlyphClock(glyph);
    glyph.start();
    expect(rings.map((ring) => ring.startTime)).toEqual([0, 0]);
  });

  it("leaves a one-shot where it started, or it would jump to its end", () => {
    const fade = animation(1, 1200);
    const glyph = new Glyph([fade]);
    shareGlyphClock(glyph);
    glyph.start();
    expect(fade.startTime).toBe(1200);
  });

  it("puts a loop with a set number of repeats back to its last whole period", () => {
    const bounce = animation(10, 2050, "glyph-bounce");
    const glyph = new Glyph([bounce]);
    shareGlyphClock(glyph);
    glyph.start();
    expect(bounce.startTime).toBe(1600);
  });

  it("leaves a loop alone when its period is not a number to count in", () => {
    const bounce = animation(10, 2050, "glyph-bounce", "auto");
    const glyph = new Glyph([bounce]);
    shareGlyphClock(glyph);
    glyph.start();
    expect(bounce.startTime).toBe(2050);
  });

  it("leaves the terminal cursor alone, which must show while typing", () => {
    const cursor = animation(Infinity, 1200, "blink_block_1");
    const glyph = new Glyph([cursor]);
    shareGlyphClock(glyph);
    glyph.start();
    expect(cursor.startTime).toBe(1200);
  });

  it("ignores a target that cannot be animated, and one with no effect left", () => {
    const bare = new EventTarget();
    shareGlyphClock(bare);
    expect(() => bare.dispatchEvent(new Event("animationstart"))).not.toThrow();
    const spent = { animationName: "glyph-ring", startTime: 5, effect: null };
    const glyph = new Glyph([spent]);
    shareGlyphClock(glyph);
    glyph.start();
    expect(spent.startTime).toBe(5);
  });

  it("stops when told to", () => {
    const ring = animation(Infinity, 1200);
    const glyph = new Glyph([ring]);
    shareGlyphClock(glyph)();
    glyph.start();
    expect(ring.startTime).toBe(1200);
  });
});
