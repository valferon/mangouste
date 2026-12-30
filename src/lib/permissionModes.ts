/** The permission modes a session runs in, named for people. */

export const PERMISSION_MODES = ["default", "acceptEdits", "plan", "bypassPermissions"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

interface ModeText {
  label: string;
  what: string;
}

const TEXT: Record<PermissionMode, ModeText> = {
  default: { label: "Ask", what: "asks before edits and commands" },
  acceptEdits: { label: "Accept edits", what: "edits freely, asks before commands" },
  plan: { label: "Plan", what: "reads and plans, changes nothing" },
  bypassPermissions: { label: "Bypass", what: "never asks" },
};

/**
 * Takes a plain string because the modes that arrive from the CLI are whatever
 * it sends, not our literal union: an unknown one is shown as it came rather
 * than swallowed.
 */
export const modeLabel = (mode: string): string => (TEXT as Record<string, ModeText>)[mode]?.label ?? mode;
export const modeMeaning = (mode: string): string => (TEXT as Record<string, ModeText>)[mode]?.what ?? "";

/**
 * What Shift+Tab moves to, as in the CLI. Bypass is not on the way round: the
 * one mode that never asks is picked by name or not at all.
 */
export function nextMode(mode: string): PermissionMode {
  const round: PermissionMode[] = ["default", "acceptEdits", "plan"];
  const at = round.findIndex((known) => known === mode);
  return round[(at + 1) % round.length];
}
