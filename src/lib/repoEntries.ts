/**
 * The repos the palette and the title bar offer: the ones worked in, then the
 * rest of the workspace.
 */

import type { ProjectGroup, RepoInfo } from "./types";

export interface RepoEntry {
  path: string;
  label: string;
  /** Sessions currently active or awaiting. */
  live: number;
  total: number;
  /** Newest session activity, 0 when the repo has no sessions. */
  lastActivityMs: number;
}

/**
 * Build the candidate list: repos that have sessions first, newest activity
 * first, then every other git repo alphabetically.
 *
 * Recency comes from the session store rather than the filesystem, so "recent"
 * means "recently worked on with Claude", which is the thing worth reopening.
 */
export function buildEntries(groups: ProjectGroup[], repos: RepoInfo[]): RepoEntry[] {
  // Several project dirs can resolve to one cwd (a worktree's session that cd'd
  // back to the main checkout), and the row is keyed by path: fold them, or
  // React's duplicate keys leave stale copies behind as the filter changes.
  const byPath = new Map<string, RepoEntry>();
  for (const group of groups) {
    const prev = byPath.get(group.cwd);
    const live = group.sessions.filter((s) => s.status === "active" || s.status === "awaiting").length;
    const lastActivityMs = group.sessions[0]?.lastActivityMs ?? 0;
    byPath.set(group.cwd, {
      path: group.cwd,
      label: group.label,
      live: (prev?.live ?? 0) + live,
      total: (prev?.total ?? 0) + group.sessions.length,
      lastActivityMs: Math.max(prev?.lastActivityMs ?? 0, lastActivityMs),
    });
  }
  const entries = [...byPath.values()];

  const seen = new Set(byPath.keys());
  const rest = repos
    .filter((repo) => !seen.has(repo.path))
    .map((repo) => ({ path: repo.path, label: repo.name, live: 0, total: 0, lastActivityMs: 0 }))
    .sort((a, b) => a.label.localeCompare(b.label));

  entries.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  return [...entries, ...rest];
}

export function relativeAge(ms: number): string {
  if (!ms) return "";
  const seconds = Math.max(0, (Date.now() - ms) / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

/**
 * Entries matching `query`, best first.
 *
 * Matching is a subsequence test over the repo name, then a substring test over
 * the full path — so "pay" finds `payments-service` and "ws/an" finds
 * `~/workspace/ansible`. A subsequence is loose ("ans" is in `mangouste`), so a
 * name holding the query as a run ranks ahead; within a rank, the incoming
 * recency order holds.
 */
export function filterEntries(all: RepoEntry[], query: string): RepoEntry[] {
  return rankEntries(all, query).map((ranked) => ranked.entry);
}

export interface RankedRepo {
  entry: RepoEntry;
  /** 0 when the name holds the query as a run; the rest are guesses. */
  rank: number;
}

export function rankEntries(all: RepoEntry[], query: string): RankedRepo[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return all.map((entry) => ({ entry, rank: 0 }));
  const rank = (entry: RepoEntry): number => {
    const label = entry.label.toLowerCase();
    if (label.includes(needle)) return 0;
    if (isSubsequence(needle, label)) return 1;
    if (entry.path.toLowerCase().includes(needle)) return 2;
    return -1;
  };
  return all
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((ranked) => ranked.rank >= 0)
    .sort((a, b) => a.rank - b.rank);
}

/**
 * True when a click or Enter asks for a new window: Ctrl/Cmd or Shift held,
 * the modifiers a browser uses for "open in new window" on a link.
 */
export function wantsNewWindow(event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
  return event.ctrlKey || event.metaKey || event.shiftKey;
}

/** True when every character of `needle` appears in `haystack`, in order. */
function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (const char of haystack) {
    if (char === needle[i]) i += 1;
    if (i === needle.length) return true;
  }
  return i === needle.length;
}
