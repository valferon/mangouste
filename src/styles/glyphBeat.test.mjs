import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const BEAT_MS = 100;

/**
 * The stylesheets, as text. Read from disk, and so not TypeScript: vitest hands
 * an imported stylesheet over empty, and the app's types have no `node:fs`.
 *
 * The rule is about the numbers in them: one loop stepping off the beat gives
 * the whole rail a second set of repaints, and nothing on screen looks wrong.
 */
const CSS = ["src/styles.css", ...readdirSync("src/styles").map((name) => `src/styles/${name}`)]
  .filter((path) => path.endsWith(".css"))
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

/** Every loop declared, with its steps per keyframe interval: 1 for `step-end`. */
const LOOPS = [
  ...CSS.matchAll(/animation:\s*(glyph-[\w-]+|pulse) ([\d.]+)s (?:step-end|steps\((\d+)[^)]*\))/g),
].map(([, name, seconds, steps]) => ({
  name,
  periodMs: Number(seconds) * 1000,
  steps: steps ? Number(steps) : 1,
}));

/** The keyframe offsets of an animation, as fractions, in order. */
function offsets(name) {
  const start = CSS.indexOf(`@keyframes ${name} {`);
  const body = CSS.slice(start, CSS.indexOf("\n}\n", start));
  // Selectors only, by their indent: `color-mix(… 55%, …)` is not an offset.
  const found = [...body.matchAll(/^ {2}([\d.]+)%/gm)].map((match) => Number(match[1]) / 100);
  return [...new Set([0, ...found, 1])].sort((a, b) => a - b);
}

describe("the glyphs' shared beat", () => {
  it("finds the loops it is about", () => {
    expect(new Set(LOOPS.map((loop) => loop.name))).toEqual(
      new Set(["glyph-ring", "glyph-shuttle", "glyph-bounce", "glyph-ping", "pulse"]),
    );
  });

  it.each(LOOPS)("$name changes only on the beat", ({ name, periodMs, steps }) => {
    const stops = offsets(name);
    for (let i = 1; i < stops.length; i++) {
      const step = ((stops[i] - stops[i - 1]) * periodMs) / steps;
      const beats = step / BEAT_MS;
      expect(Math.abs(beats - Math.round(beats)), `${name} steps every ${step}ms`).toBeLessThan(1e-6);
      expect(Math.round(beats)).toBeGreaterThan(0);
    }
  });
});
