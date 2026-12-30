import { useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { msToNextSecond, SPINNER_MS } from "../lib/activityTicks";
import {
  bufferingFilter,
  formatElapsed,
  processRows,
  type ProbeProcess,
} from "../lib/processTree";
import { OutputFollow } from "./OutputFollow";

/**
 * Whimsical verbs, in the spirit of the Claude Code CLI spinner.
 *
 * Purely decorative: the technical phase goes to the status bar. This line
 * exists so the transcript itself shows that something is happening, rather
 * than ending on a silent blank space.
 */
const VERBS = [
  "Calculating",
  "Transmuting",
  "Combobulating",
  "Percolating",
  "Ruminating",
  "Untangling",
  "Marinating",
  "Noodling",
  "Conjuring",
  "Tessellating",
  "Reticulating",
  "Germinating",
];

/** Braille spinner: one cell, no layout shift as it turns. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Long enough to read, short enough to prove the UI is still alive. */
const VERB_MS = 4000;

interface ActivityProps {
  /** Shown after the verb, e.g. a running tool's name. */
  detail?: string | null;
  /** When the turn started, for the elapsed counter. */
  startedAt?: number | null;
  /** Second line: the process actually executing right now, from the probe. */
  sub?: string | null;
  /**
   * At `verbose`: everything running, drawn as a tree in place of `sub`. A
   * call that pipes through `grep` or captures with `$(...)` writes nothing to
   * its output file until it ends, so these lines are its only live sign.
   */
  processes?: ProbeProcess[] | null;
  /** At `verbose`: the running call's output file, followed live. */
  output?: string | null;
}

/**
 * Whether an element is somewhere it can be seen.
 *
 * Not while its pane is hidden behind another tab, nor once the log has been
 * scrolled away from it. Observed here rather than passed down, since only the
 * scroller knows the second one.
 */
function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      // The last entry is the newest, when several changes arrive together.
      setOnScreen(entries[entries.length - 1].isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return onScreen;
}

/** The turning glyph, on its own so a frame re-renders one character and not the line. */
function Spinner({ turning }: { turning: boolean }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!turning) return;
    const spin = window.setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), SPINNER_MS);
    return () => window.clearInterval(spin);
  }, [turning]);
  return <span className="activity-spinner">{FRAMES[frame]}</span>;
}

export function Activity({ detail, startedAt, sub, processes, output }: ActivityProps) {
  const line = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(line);
  const [verb, setVerb] = useState(() => Math.floor(Math.random() * VERBS.length));
  const [, tick] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (!onScreen) return;
    // Advance rather than re-randomise, so the same word never repeats twice.
    const rotate = window.setInterval(
      () => setVerb((v) => (v + 1 + Math.floor(Math.random() * (VERBS.length - 1))) % VERBS.length),
      VERB_MS,
    );
    return () => window.clearInterval(rotate);
  }, [onScreen]);

  // Once a second, for the elapsed time and the process ages.
  useEffect(() => {
    if (!onScreen) return;
    let timer = 0;
    const wait = () => {
      timer = window.setTimeout(() => {
        tick();
        wait();
      }, msToNextSecond(Date.now(), startedAt ?? null));
    };
    wait();
    return () => window.clearTimeout(timer);
  }, [onScreen, startedAt]);

  const rows = useMemo(() => (processes ? processRows(processes) : []), [processes]);
  const filter = useMemo(() => (processes ? bufferingFilter(processes) : null), [processes]);

  // Read on every render, so coming back on screen shows the right time at once.
  const now = Date.now();
  const seconds = startedAt != null ? Math.floor((now - startedAt) / 1000) : null;

  return (
    <div className="activity" aria-live="polite" ref={line}>
      <Spinner turning={onScreen} />
      <span className="activity-verb">{VERBS[verb]}…</span>
      {detail && <span className="activity-detail">{detail}</span>}
      {seconds !== null && seconds > 0 && (
        <span className="activity-elapsed">{seconds}s</span>
      )}
      <span className="activity-hint">esc to interrupt</span>
      {rows.length > 0 ? (
        <div className="activity-procs">
          {rows.map((row, index) => (
            <div className="activity-proc" key={`${index}:${row.command}`} title={row.full}>
              <span className="activity-proc-tree">{row.prefix}</span>
              <span className="activity-proc-cmd">{row.command}</span>
              {row.count > 1 && <span className="activity-proc-count">×{row.count}</span>}
              <span className="activity-proc-age">{formatElapsed(now - row.startedMs)}</span>
            </div>
          ))}
        </div>
      ) : (
        sub && <span className="activity-sub">└ {sub}</span>
      )}
      {output && (
        <div className="activity-output">
          <OutputFollow
            path={output}
            label="running"
            emptyText={
              filter
                ? `(no output yet; ${filter} is running, and output piped through it often arrives only when the command ends)`
                : null
            }
          />
        </div>
      )}
    </div>
  );
}
