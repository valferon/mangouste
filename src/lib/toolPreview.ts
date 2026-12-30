/**
 * What the spinner says a tool is doing, read out of its input while that
 * input is still streaming as partial JSON.
 *
 * The CLI sends a tool call's arguments as `input_json_delta` fragments, often
 * hundreds of them for a long `Write`. The obvious way to preview them —
 * re-run a regex over everything received so far on every fragment — costs
 * O(length) per fragment and so O(length²) per call, on the main thread, while
 * the transcript is trying to paint. This scanner instead keeps its place:
 * each fragment is looked at once, and once the previewed value has closed or
 * outgrown what the spinner can show, later fragments cost nothing.
 */

/** Longest line the spinner shows for a tool. */
export const SPINNER_DETAIL_MAX = 70;

/** One line, whitespace collapsed, clipped to the spinner's width. */
export function clipForSpinner(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SPINNER_DETAIL_MAX ? `${flat.slice(0, SPINNER_DETAIL_MAX)}…` : flat;
}

/**
 * Raw characters of the value worth reading before the preview is declared
 * final. Whitespace collapses, so this is comfortably past what
 * `SPINNER_DETAIL_MAX` can show even for an indented heredoc.
 */
const RAW_MAX = 512;

/** Keys whose value is the gist of the call, in the order they are tried. */
const KEY_PATTERN =
  /"(?:description|command|file_path|path|pattern|query|url|prompt)"\s*:\s*"/g;

/**
 * Longest text `KEY_PATTERN` can match, so the rescan window after a miss
 * can begin that far back without missing a key split across two fragments.
 */
const KEY_OVERLAP = 32;

export interface ToolPreviewScan {
  /** The tool being called, for the spinner's label. */
  readonly name: string;
  /** Everything received so far. */
  json: string;
  /** Where the next look begins. */
  scanFrom: number;
  /** Offset of the first character of the previewed value, once a key matched. */
  valueStart: number | null;
  /** The value's closing quote was seen, or enough of it was: nothing more to do. */
  final: boolean;
  /** The last preview produced, which stays the answer once `final`. */
  preview: string | null;
}

export function startToolPreview(name: string): ToolPreviewScan {
  return { name, json: "", scanFrom: 0, valueStart: null, final: false, preview: null };
}

/**
 * Feed one fragment and return the current preview, or null when there is not
 * yet anything to show.
 *
 * The returned string is identical across calls that changed nothing, so a
 * caller comparing it to the last one can skip its own update.
 */
export function advanceToolPreview(scan: ToolPreviewScan, fragment: string): string | null {
  // Final means nothing later can change the answer, so nothing later is kept
  // either: the rest of a `Write` is the file, and the spinner has no use for it.
  if (scan.final) return scan.preview;
  scan.json += fragment;

  if (scan.valueStart === null) {
    KEY_PATTERN.lastIndex = scan.scanFrom;
    const match = KEY_PATTERN.exec(scan.json);
    if (!match) {
      // Resume a little before the end, in case a key straddles this fragment
      // and the next one.
      scan.scanFrom = Math.max(0, scan.json.length - KEY_OVERLAP);
      return null;
    }
    scan.valueStart = match.index + match[0].length;
    scan.scanFrom = scan.valueStart;
  }

  // Walk the value to its closing quote, stepping over escape pairs. A lone
  // backslash at the very end is half a pair — leave it for the next fragment.
  const json = scan.json;
  let at = scan.scanFrom;
  let end: number | null = null;
  while (at < json.length) {
    const ch = json[at];
    if (ch === "\\") {
      if (at + 1 >= json.length) break;
      at += 2;
    } else if (ch === '"') {
      end = at;
      break;
    } else {
      at += 1;
    }
    if (at - scan.valueStart >= RAW_MAX) break;
  }
  scan.scanFrom = at;

  if (end !== null || at - scan.valueStart >= RAW_MAX) {
    scan.final = true;
  }
  const raw = json.slice(scan.valueStart, end ?? at);
  let text: string;
  try {
    // Only complete escape pairs are ever in `raw`, so this parses unless the
    // value itself is malformed — in which case the raw text is still a gist.
    text = JSON.parse(`"${raw}"`) as string;
  } catch {
    text = raw;
  }
  const preview = text.trim() ? clipForSpinner(text) : null;
  // Hold the last non-empty answer: a value that is all whitespace so far will
  // grow into words, and flickering the spinner to nothing in between reads as
  // the tool having gone away.
  if (preview !== null || scan.preview === null) scan.preview = preview;
  return scan.preview;
}
