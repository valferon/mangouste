/**
 * Structural equality for plain JSON data.
 *
 * The sessions scan hands the rail a fresh array every time it runs, whether or
 * not anything on disk moved — and it runs up to every 750 ms while any
 * session streams. Everything downstream keys off array identity, so a scan
 * that found nothing new still re-sorts the rail, re-renders the workbench and
 * re-walks every tab. Comparing the payload first is far cheaper than any of
 * that: one pass over the data, no allocation.
 *
 * Only for data that came through JSON: objects with prototypes, functions,
 * Dates and cycles are not what this is for and are not handled.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    // NaN never equals itself, and a JSON payload cannot carry one anyway.
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
    if (!jsonEqual(left[key], right[key])) return false;
  }
  return true;
}
