/**
 * What the palette lists for a query. Pure, so Enter can ask for the rows of
 * the text in the box and not of the text the list last caught up with.
 */

import type { Command } from "./commands";
import { fuzzyMatch, rankPaths } from "./fuzzy";
import { parsePaletteQuery } from "./paletteQuery";
import { rankEntries, type RepoEntry } from "./repoEntries";

export type Range = [number, number];

interface RowBase {
  key: string;
  /** Printed above the first row of each run that shares it. */
  section: string | null;
}

export type PaletteRow =
  | (RowBase & { kind: "repo"; repo: RepoEntry })
  | (RowBase & { kind: "file"; path: string; ranges: Range[]; line: number | null; column: number | null })
  | (RowBase & { kind: "command"; command: Command; category: string; ranges: Range[] })
  | (RowBase & { kind: "line"; line: number; column: number | null });

export interface PaletteSource {
  repos: RepoEntry[];
  /** Relative to the active repo. */
  files: readonly string[];
  /** The ones with a tab, relative the same way. */
  openFiles: ReadonlySet<string>;
  /** Name of the active repo, for the heading over its files. */
  repoName: string;
  commands: readonly Command[];
  /** Ids, latest first. */
  recentCommands: readonly string[];
  hasActiveFile: boolean;
}

const MAX_FILES = 60;
/** Repos listed ahead of the files. The rest follow them: a cap would hide one. */
const LEADING_REPOS = 5;

const CATEGORY: Record<string, string> = {
  file: "File",
  edit: "Edit",
  view: "View",
  terminal: "Terminal",
  help: "Help",
};

/** The menu a command lives in, from its id. Themes are named for what they are. */
export function categoryOf(id: string): string {
  if (id.startsWith("view.theme.")) return "Color Theme";
  return CATEGORY[id.split(".")[0]] ?? "";
}

/** `File: New Session`, which is also what the query is matched against. */
export const commandTitle = (category: string, label: string): string =>
  category === "" ? label : `${category}: ${label}`;

function commandRows(source: PaletteSource, needle: string): PaletteRow[] {
  const recent = new Map(source.recentCommands.map((id, index) => [id, index]));
  const matched = source.commands
    .filter((command) => !command.disabled)
    .map((command, order) => {
      const category = categoryOf(command.id);
      const match = fuzzyMatch(needle, commandTitle(category, command.label));
      return { command, category, match, order };
    })
    .flatMap(({ match, ...rest }) => (match ? [{ ...rest, match }] : []));
  const used = (id: string) => recent.get(id) ?? Infinity;
  matched.sort(
    (a, b) =>
      b.match.score - a.match.score ||
      // `Infinity - Infinity` is NaN, which a sort takes as "equal" at best.
      (used(a.command.id) === used(b.command.id) ? 0 : used(a.command.id) - used(b.command.id)) ||
      a.order - b.order,
  );
  return matched.map(({ command, category, match }) => ({
    kind: "command",
    key: command.id,
    section: needle === "" && recent.has(command.id) ? "Recently used" : needle === "" ? "Commands" : null,
    command,
    category,
    ranges: match.ranges,
  }));
}

function openRows(
  source: PaletteSource,
  query: { needle: string; line: number | null; column: number | null },
): PaletteRow[] {
  const { needle, line, column } = query;
  const repos = rankEntries(source.repos, needle);
  const repoRow = (section: string) => (ranked: { entry: RepoEntry }): PaletteRow => ({
    kind: "repo",
    key: `repo:${ranked.entry.path}`,
    section,
    repo: ranked.entry,
  });
  if (needle === "") return repos.map(repoRow("Repositories"));

  const files: PaletteRow[] = rankPaths(source.files, needle, MAX_FILES, source.openFiles).map(
    ({ path, ranges }) => ({
      kind: "file",
      key: `file:${path}`,
      section: source.repoName === "" ? "Files" : `Files in ${source.repoName}`,
      path,
      ranges,
      line,
      column,
    }),
  );
  // A dot, a slash or a line number is how files are written, not repos.
  const meansFile = line !== null || /[./]/.test(needle);
  const leading = meansFile ? [] : repos.filter((ranked) => ranked.rank === 0).slice(0, LEADING_REPOS);
  const rest = repos.filter((ranked) => !leading.includes(ranked));
  return [
    ...leading.map(repoRow("Repositories")),
    ...files,
    ...rest.map(repoRow(leading.length > 0 ? "More repositories" : "Repositories")),
  ];
}

export function paletteRows(source: PaletteSource, text: string): PaletteRow[] {
  const query = parsePaletteQuery(text);
  if (query.mode === "command") return commandRows(source, query.needle);
  if (query.mode === "open") return openRows(source, query);
  if (query.line === null || !source.hasActiveFile) return [];
  return [{ kind: "line", key: "line", section: null, line: query.line, column: query.column }];
}
