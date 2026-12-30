/**
 * Matching what somebody typed against names and paths, the way an editor's
 * palette does: loose about what matches, strict about what comes first.
 *
 * Each word of the query is placed in the best tier it reaches, and a tier
 * always beats the ones below it. A single additive score is the usual way to
 * do this and the usual way to get it wrong: enough small bonuses for scattered
 * letters in a long path end up above the file whose name is the query.
 */

export interface FuzzyMatch {
  score: number;
  /** `[start, end)` in UTF-16 units, sorted and joined where they touch. */
  ranges: [number, number][];
}

export interface PathHit extends FuzzyMatch {
  path: string;
}

/** A run of the query in the name; its initials; a run in the path; scattered. */
const TIER = { nameRun: 4000, initials: 3000, pathRun: 2000, nameLoose: 1000, pathLoose: 0 } as const;
const AT_START = 300;
const AT_WORD = 200;
/** Worth a few characters of name, not a tier. */
const OPEN_BONUS = 60;

/**
 * Lower case at the same length, since ranges index into the original. A few
 * characters grow when lowered, and those are left as they are.
 */
function lowered(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  return [...text].map((char) => (char.toLowerCase().length === char.length ? char.toLowerCase() : char)).join("");
}

/** ASCII by code first: this runs on every character of every path in the repo. */
function isUpper(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < 128 ? code >= 65 && code <= 90 : char !== char.toLowerCase();
}

function isWordChar(char: string): boolean {
  const code = char.charCodeAt(0);
  if (code >= 128) return /[\p{L}\p{N}]/u.test(char);
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);
}

/** Whether a word starts at `at`: after a separator, or on a capital. */
function startsWord(text: string, at: number): boolean {
  if (at === 0) return true;
  if (!isWordChar(text[at - 1])) return true;
  return isUpper(text[at]) && !isUpper(text[at - 1]);
}

interface Placed {
  score: number;
  at: number[];
}

const run = (start: number, length: number): number[] =>
  Array.from({ length }, (_, offset) => start + offset);

/** The best contiguous copy of `needle` from `from` on: at a word if there is one. */
function findRun(text: string, lower: string, needle: string, from: number): Placed | null {
  let first = -1;
  for (let at = lower.indexOf(needle, from); at !== -1; at = lower.indexOf(needle, at + 1)) {
    if (at === from) return { score: AT_START, at: run(at, needle.length) };
    if (startsWord(text, at)) return { score: AT_WORD, at: run(at, needle.length) };
    if (first === -1) first = at;
  }
  return first === -1 ? null : { score: 0, at: run(first, needle.length) };
}

/** Every character either starts a word or follows the one before: `fv`, `quipro`. */
function findInitials(text: string, lower: string, needle: string, from: number): number[] | null {
  const at: number[] = [];
  let next = from;
  for (const char of needle) {
    const previous = at.at(-1);
    if (previous !== undefined && lower[previous + 1] === char) {
      at.push(previous + 1);
      next = previous + 2;
      continue;
    }
    let found = lower.indexOf(char, next);
    while (found !== -1 && !startsWord(text, found)) found = lower.indexOf(char, found + 1);
    if (found === -1) return null;
    at.push(found);
    next = found + 1;
  }
  return at;
}

/** Whether every character is there in order, without saying where. */
function holds(lower: string, needle: string): boolean {
  let next = 0;
  for (const char of needle) {
    const found = lower.indexOf(char, next);
    if (found === -1) return false;
    next = found + 1;
  }
  return true;
}

function findLoose(lower: string, needle: string, from: number): Placed | null {
  const at: number[] = [];
  let next = from;
  for (const char of needle) {
    const found = lower.indexOf(char, next);
    if (found === -1) return null;
    at.push(found);
    next = found + 1;
  }
  const gaps = at[at.length - 1] - at[0] + 1 - needle.length;
  return { score: -Math.min(gaps, 400), at };
}

function placeWord(text: string, lower: string, word: string, name: number): Placed | null {
  // The cheap refusal first: most of a repo does not match, on every keystroke.
  if (!holds(lower, word)) return null;
  const inName = findRun(text, lower, word, name);
  if (inName) return { score: TIER.nameRun + inName.score, at: inName.at };
  const initials = findInitials(text, lower, word, name);
  if (initials) return { score: TIER.initials, at: initials };
  const inPath = findRun(text, lower, word, 0);
  if (inPath) return { score: TIER.pathRun + inPath.score, at: inPath.at };
  const loose = findLoose(lower, word, name);
  if (loose) return { score: TIER.nameLoose + loose.score, at: loose.at };
  const anywhere = findLoose(lower, word, 0);
  return anywhere && { score: TIER.pathLoose + anywhere.score, at: anywhere.at };
}

function joined(at: Iterable<number>): [number, number][] {
  const ranges: [number, number][] = [];
  for (const index of [...new Set(at)].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last[1] === index) last[1] = index + 1;
    else ranges.push([index, index + 1]);
  }
  return ranges;
}

const wordsOf = (query: string): string[] => lowered(query).split(/\s+/).filter(Boolean);

function place(words: readonly string[], text: string): Placed | null {
  const lower = lowered(text);
  const name = text.lastIndexOf("/") + 1;
  let score = 0;
  const at: number[] = [];
  for (const word of words) {
    const placed = placeWord(text, lower, word, name);
    if (placed === null) return null;
    score += placed.score;
    at.push(...placed.at);
  }
  // Between equals, the name with less in it that was not asked for.
  return { score: score - (text.length - name) - Math.min(name, 200) / 10, at };
}

/** Match `query` against one string. Every word must be in it, in any order. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const words = wordsOf(query);
  if (words.length === 0) return { score: 0, ranges: [] };
  const placed = place(words, text);
  return placed && { score: placed.score, ranges: joined(placed.at) };
}

/** The best `limit` of `paths`, best first. `open` breaks near ties. */
export function rankPaths(
  paths: readonly string[],
  query: string,
  limit: number,
  open: ReadonlySet<string>,
): PathHit[] {
  const words = wordsOf(query);
  if (words.length === 0) return [];
  const hits: { path: string; placed: Placed; score: number }[] = [];
  for (const path of paths) {
    const placed = place(words, path);
    if (placed) hits.push({ path, placed, score: placed.score + (open.has(path) ? OPEN_BONUS : 0) });
  }
  return hits
    // Not `localeCompare`: a short query ties by the thousand.
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .slice(0, limit)
    .map(({ path, placed, score }) => ({ path, score, ranges: joined(placed.at) }));
}
