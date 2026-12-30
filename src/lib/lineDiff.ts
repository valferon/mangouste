/**
 * Which lines differ between two texts.
 *
 * `@codemirror/merge` compares characters, and gives up on a range past a few
 * thousand of them: a dozen edits spread over a big file came back as one
 * change covering nearly all of it. Compared by line there is much less to look
 * at, so each distinct line stands in as one character.
 *
 * That alone still gave up once enough lines had changed. So the texts are
 * first pinned together at the lines each of them has exactly once, which in
 * code is most of them, and only what lies between two pins is searched.
 */

import { diff } from "@codemirror/merge";

/** Lines `[fromA, toA)` became lines `[fromB, toB)`, counted from 0. */
export interface LineChange {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

/**
 * For what is between two pins, in lines, and ms. Past either the answer is
 * coarser, not late: this runs on a keystroke.
 */
const SCAN_LIMIT = 1000;
const TIME_LIMIT_MS = 60;

/** What a line only one side has is written as. Never equal, so never matched. */
const ONLY_A = "\u0001";
const ONLY_B = "\u0002";
const FIRST_CODE = 3;
/** Surrogates are left out: the library reads two of them as one character. */
const SURROGATES_FROM = 0xd800;
const SURROGATES = 0x800;
const MAX_CODE = 0xffff - SURROGATES;

const codeChar = (code: number): string =>
  String.fromCharCode(code < SURROGATES_FROM ? code : code + SURROGATES);

type Lines = readonly string[];

/** Both sides as strings of one character a line, equal where the lines are. */
function encode(before: Lines, after: Lines): [string, string] {
  const inBefore = new Set(before);
  const codes = new Map<string, string>();
  const encodedAfter = after.map((line) => {
    const known = codes.get(line);
    if (known !== undefined) return known;
    const code = FIRST_CODE + codes.size;
    // More distinct lines than there are characters: the rest count as changed.
    if (!inBefore.has(line) || code > MAX_CODE) return ONLY_B;
    const char = codeChar(code);
    codes.set(line, char);
    return char;
  });
  return [before.map((line) => codes.get(line) ?? ONLY_A).join(""), encodedAfter.join("")];
}

/** Where each line is, or -1 for one that is there more than once. */
function places(lines: Lines): Map<string, number> {
  const at = new Map<string, number>();
  lines.forEach((line, index) => at.set(line, at.has(line) ? -1 : index));
  return at;
}

/** The longest run of `pairs`, sorted by their first, whose seconds go up too. */
function longestRising(pairs: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> {
  /** The pair ending the best run of each length so far, and what each came after. */
  const ends: number[] = [];
  const previous = new Array<number>(pairs.length);
  pairs.forEach(([, b], index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[ends[mid]][1] < b) low = mid + 1;
      else high = mid;
    }
    previous[index] = low === 0 ? -1 : ends[low - 1];
    ends[low] = index;
  });
  const run: Array<readonly [number, number]> = [];
  for (let at = ends.at(-1) ?? -1; at >= 0; at = previous[at]) run.push(pairs[at]);
  return run.reverse();
}

/** Lines that are in both texts, once in each, and in the same order in both. */
function pins(before: Lines, after: Lines): Array<readonly [number, number]> {
  const inAfter = places(after);
  const pairs = [...places(before)].flatMap(([line, a]) => {
    const b = inAfter.get(line);
    return a >= 0 && b !== undefined && b >= 0 ? [[a, b] as const] : [];
  });
  return longestRising(pairs);
}

/** The changes taking `before` to `after`, in order, with a kept line between any two. */
export function lineDiff(before: Lines, after: Lines): LineChange[] {
  const [a, b] = encode(before, after);
  if (a === b) return [];
  const until = performance.now() + TIME_LIMIT_MS;
  const changes: LineChange[] = [];
  let fromA = 0;
  let fromB = 0;
  // Past the last pin is one more stretch, up to where both texts end.
  for (const [pinA, pinB] of [...pins(before, after), [a.length, b.length] as const]) {
    if (pinA > fromA || pinB > fromB) {
      const config = { scanLimit: SCAN_LIMIT, timeout: Math.max(1, until - performance.now()) };
      for (const change of diff(a.slice(fromA, pinA), b.slice(fromB, pinB), config)) {
        changes.push({
          fromA: change.fromA + fromA,
          toA: change.toA + fromA,
          fromB: change.fromB + fromB,
          toB: change.toB + fromB,
        });
      }
    }
    fromA = pinA + 1;
    fromB = pinB + 1;
  }
  return changes;
}
