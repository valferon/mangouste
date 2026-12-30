/**
 * One clock for every looping glyph of ours.
 *
 * The rail's animations are step-timed so that WebKit can sleep between steps
 * (see `.glyph-bead` in styles.css). That only holds while the glyphs step
 * together. A CSS animation starts when its row mounts, so nineteen subagent
 * rows that appeared one by one keep nineteen clocks, and between them there is
 * a step due on nearly every frame. Measured on WebKitGTK with three live
 * sessions and nineteen agents: 18% of a core on their own clocks, 10% on one.
 * The stylesheet does the other half: every step in it falls on a tenth of a
 * second, so loops with different periods are due together as well.
 *
 * Counting every loop from the page's own zero puts equal periods in step
 * whenever they started, and costs no component anything: a new row's glyph
 * says it has started, and is moved onto the clock then.
 */

/**
 * The animations in styles.css that glyphs and status dots run on.
 *
 * Named, not "whatever loops", because not every loop is ours to move. The
 * terminal's cursor is one: xterm draws it afresh on each echo so that it shows
 * while typing, and on a shared clock it would be gone for half of every
 * second instead.
 */
const GLYPH_ANIMATION = /^(glyph-.+|pulse)$/;

/**
 * Where on the shared clock a glyph's animation belongs, or null to leave it.
 *
 * An endless one counts from zero. One that repeats a set number of times goes
 * back to the last whole period, which puts it in step with the others and
 * still leaves it its repeats: from zero it would already be over. A one-shot
 * keeps its own start.
 */
function clockStart(animation: Animation): number | null {
  if (!GLYPH_ANIMATION.test((animation as Partial<CSSAnimation>).animationName ?? "")) return null;
  const timing = animation.effect?.getTiming();
  if (timing?.iterations === Infinity) return 0;
  const { startTime } = animation;
  if ((timing?.iterations ?? 1) <= 1 || typeof startTime !== "number") return null;
  const period = typeof timing?.duration === "number" ? timing.duration : 0;
  return period > 0 ? Math.floor(startTime / period) * period : null;
}

/** Keep every glyph under `root` on one clock. Returns the way to stop. */
export function shareGlyphClock(root: EventTarget): () => void {
  const onStart = (event: Event) => {
    const glyph = event.target as Partial<Element> | null;
    for (const animation of glyph?.getAnimations?.() ?? []) {
      const start = clockStart(animation);
      if (start !== null) animation.startTime = start;
    }
  };
  root.addEventListener("animationstart", onStart);
  return () => root.removeEventListener("animationstart", onStart);
}
