/**
 * What a typed workspace root comes to once the field is done with, or null
 * when there is nothing to change.
 *
 * Settings holds the text as a draft and asks this on Enter, on blur and when
 * the dialog goes away. Handing over every keystroke saved and scanned each
 * half-typed path on the way, and a cleared field snapped back to the default
 * folder before anything could be typed into it. An empty draft is a field
 * someone gave up on, not a request to scan nothing.
 */
export function committedRoot(draft: string, current: string): string | null {
  const typed = draft.trim();
  return typed === "" || typed === current ? null : typed;
}
