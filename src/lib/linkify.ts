/**
 * Finding the URLs and file paths in a run of text, so they can be clicked.
 *
 * A session's output is full of things you want to open: the PR URL `gh` just
 * printed, the `src/App.tsx:3626` a grep found, the absolute path a build
 * failed in, the `README.md` Claude says it edited. Rendered as plain text,
 * every one of them is a copy, a paste and a search in another window.
 *
 * This file only says where the candidates are. Whether a path candidate is a
 * link is decided later, against the disk (`pathKinds.ts`): `and/or`,
 * `Node.js` and `2026/12/15` all look like paths, and only a stat can tell a
 * real one from prose. So the rules here lean towards finding too much, and
 * the cases they do refuse are the ones a stat would waste time on: versions,
 * abbreviations, method calls, e-mail domains.
 *
 * Pure and linear in the text, so tool output of any size costs one pass, and
 * every awkward case is a string in a test.
 */

export type LinkSegment =
  | { kind: "text"; text: string }
  | { kind: "url"; text: string; href: string }
  | {
      kind: "path";
      /** Exactly as written, line suffix included, for display. */
      text: string;
      /** The path alone, still relative or `~/` as written. */
      path: string;
      /** 1-based, from a `:12`, `:12:5`, `#L12` or `(12,5)` suffix. */
      line: number | null;
      column: number | null;
    };

export interface PathRef {
  path: string;
  line: number | null;
  column: number | null;
}

/** Characters past this are returned as text without being looked at. */
export const LINKIFY_LIMIT = 200_000;

/**
 * A URL runs to the next space, quote, angle bracket or backslash; what it
 * ends with is cleaned up afterwards, since a sentence's punctuation is not
 * part of it. The backslash is for JSON-escaped output, where a URL is
 * followed by a literal `\n` and would otherwise swallow the next line.
 */
const URL_RE = /\b(?:https?|file):\/\/[^\s<>"'`\\]+/gi;

/**
 * One path candidate: segments of name characters joined by slashes, an
 * optional trailing slash, then an optional line suffix (`:12`, `:12:5`,
 * `#L12`, each optionally a range, or tsc's `(12,5)`). `@` belongs to a segment
 * so scoped packages (`node_modules/@xterm/xterm`) stay whole; a leading one is
 * a mention's sigil and is handed back to the text.
 *
 * tsc's form needs both numbers, or `foo.bar(1)` would be a file at line 1.
 *
 * Name characters are Unicode letters, marks and digits, not `\w`: with the
 * ASCII class, `src/lib/émoji.ts` matched as the folder `src/lib/` and the
 * click revealed the parent instead of opening the file.
 */
const PATH_RE =
  /(~\/)?([\p{L}\p{M}\p{N}_.@+-]+(?:\/[\p{L}\p{M}\p{N}_.@+-]+)*|\/[\p{L}\p{M}\p{N}_.@+-]+(?:\/[\p{L}\p{M}\p{N}_.@+-]+)*)(\/)?(?::(\d+)(?::(\d+))?|#L(\d+)|\((\d+),(\d+)\))?(?:-L?\d+)?/gu;

/** A file name with an extension, for the candidates with no slash at all. */
const BARE_NAME = /^[\p{L}\p{M}\p{N}_+-]+(?:\.[\p{L}\p{M}\p{N}_+-]+)*\.[A-Za-z][A-Za-z0-9]*$/u;

/**
 * Shortest bare name worth a stat: `e.g`, `i.e` and their like are three
 * characters, and so few real files are that `main.c` is worth losing.
 */
const BARE_MIN = 4;

/** What a sentence can leave stuck to the end of a URL. */
const URL_TRAILING = new Set([".", ",", ";", ":", "!", "?", "'", '"', "*", "_"]);

const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const OPENERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/**
 * A URL without the punctuation and unbalanced brackets around it.
 *
 * One count, then one walk back from the end, peeling sentence punctuation and
 * any closer that has no opener left to match. Written as a scan because the
 * obvious loop (strip a regex, recount, repeat) is quadratic: a URL followed
 * by 20k `)` held the window for seconds, on every render of that output.
 */
function trimUrl(raw: string): string {
  // Closers minus openers, per bracket kind, over the whole URL.
  const unmatched: Record<string, number> = { ")": 0, "]": 0, "}": 0 };
  for (const char of raw) {
    if (char in CLOSERS) unmatched[char] += 1;
    else if (char in OPENERS) unmatched[OPENERS[char]] -= 1;
  }
  let end = raw.length;
  while (end > 0) {
    const char = raw[end - 1];
    if (URL_TRAILING.has(char)) end -= 1;
    else if (char in CLOSERS && unmatched[char] > 0) {
      unmatched[char] -= 1;
      end -= 1;
    } else break;
  }
  return raw.slice(0, end);
}

/** The path a `file://` URL names, with the line a `#L12` fragment points at. */
function fileUrlRef(url: string): PathRef {
  const line = /#L(\d+)(?:-L?\d+)?$/.exec(url)?.[1];
  const path = url.replace(/^file:\/\//i, "").replace(/[?#].*$/, "");
  let decoded = path;
  try {
    decoded = decodeURI(path);
  } catch {
    // A malformed escape is left as written.
  }
  return { path: decoded, line: toNumber(line), column: null };
}

function pushText(segments: LinkSegment[], text: string) {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last?.kind === "text") last.text += text;
  else segments.push({ kind: "text", text });
}

/** How many dots `body` ends in. Counted back from the end: `/\.+$/` retries
    from every dot, which is quadratic on a test runner's progress line. */
function trailingDots(body: string): number {
  let at = body.length;
  while (at > 0 && body[at - 1] === ".") at -= 1;
  return body.length - at;
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * The path candidates in a stretch of text that holds no URL.
 *
 * Each match is checked and, when refused, left as text: the regex has already
 * stepped past it, so a refused candidate costs nothing more.
 */
function findPaths(text: string, segments: LinkSegment[]) {
  let at = 0;
  PATH_RE.lastIndex = 0;
  for (let match = PATH_RE.exec(text); match !== null; match = PATH_RE.exec(text)) {
    const start = match.index;
    if (match[0] === "") {
      PATH_RE.lastIndex += 1;
      continue;
    }
    const home = match[1] ?? "";
    let body = match[2];
    let lead = "";
    // A leading `@` is a mention (`@src/lib/ipc.ts`), not part of the name.
    if (!home && body.startsWith("@")) {
      lead = body.match(/^@+/)?.[0] ?? "";
      body = body.slice(lead.length);
    }
    const slash = match[3] ?? "";
    const line = match[4] ?? match[6] ?? match[7];
    const hasSuffix = line !== undefined;
    // Without a suffix, trailing dots are the sentence's: `see README.md.`.
    let tail = "";
    if (!hasSuffix && !slash) {
      const kept = body.length - trailingDots(body);
      tail = body.slice(kept);
      body = body.slice(0, kept);
    }
    const end = start + match[0].length;
    const path = `${home}${body}${slash}`;
    const anchored = home !== "" || body.startsWith("/") || /^\.{1,2}\//.test(body);
    const nested = body.includes("/");
    const followedByCall = text[end] === "(";
    const bare =
      !anchored &&
      !nested &&
      !body.includes("@") &&
      !followedByCall &&
      body.length >= BARE_MIN &&
      BARE_NAME.test(body);
    if (!body || (!anchored && !nested && !bare)) continue;

    pushText(segments, text.slice(at, start) + lead);
    const shown = match[0].slice(lead.length, match[0].length - tail.length);
    segments.push({
      kind: "path",
      text: shown,
      path,
      line: toNumber(line),
      column: toNumber(match[5] ?? match[8]),
    });
    at = end - tail.length;
  }
  pushText(segments, text.slice(at));
}

/**
 * Split `text` into plain runs, URLs and path candidates.
 *
 * URLs are found first and their insides are never searched for paths, so a
 * GitHub URL is one link rather than a link with a path inside it. A `file://`
 * URL is reported as the path it names.
 */
export function linkify(text: string, limit = LINKIFY_LIMIT): LinkSegment[] {
  const segments: LinkSegment[] = [];
  const scanned = text.length > limit ? text.slice(0, limit) : text;
  let at = 0;
  URL_RE.lastIndex = 0;
  for (let match = URL_RE.exec(scanned); match !== null; match = URL_RE.exec(scanned)) {
    const url = trimUrl(match[0]);
    if (!url.includes("://") || url.endsWith("://")) continue;
    findPaths(scanned.slice(at, match.index), segments);
    if (/^file:/i.test(url)) {
      segments.push({ kind: "path", text: url, ...fileUrlRef(url) });
    } else {
      segments.push({ kind: "url", text: url, href: url });
    }
    at = match.index + url.length;
    URL_RE.lastIndex = at;
  }
  findPaths(scanned.slice(at), segments);
  pushText(segments, text.slice(scanned.length));
  return segments;
}

/**
 * A whole span read as one path, for inline code: `src/lib/paths.ts:42`.
 *
 * Null unless the span is a path candidate from end to end, so a command
 * (`cat /x/y`) or an identifier stays code.
 */
export function parsePathRef(text: string): PathRef | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const segments = linkify(trimmed);
  if (segments.length !== 1) return null;
  const [only] = segments;
  if (only.kind !== "path") return null;
  return { path: only.path, line: only.line, column: only.column };
}
