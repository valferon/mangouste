import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { copyText } from "../lib/editing";
import {
  appendPage,
  breaksAncestry,
  layoutGraph,
  layoutList,
  reloadLimit,
  type GraphEdge,
  type GraphRow,
} from "../lib/graph";
import { ClearIcon, ExpandIcon, HistoryIcon, RefreshIcon } from "../lib/icons";
import {
  gitBranchList,
  gitCommitDetail,
  gitLog,
  gitRangeFile,
  gitRangeFiles,
  gitShow,
  gitShowFile,
  revealPath,
} from "../lib/ipc";
import { useMenu, type MenuEntry } from "../lib/menu";
import { baseName, parentDir } from "../lib/paths";
import { collapseRefs, describeRefs, type CommitRef } from "../lib/refs";
import type {
  BranchList,
  Commit,
  CommitDetail,
  CommitFile,
  LogFilter,
  LogRange,
} from "../lib/types";

interface HistoryPaneProps {
  cwd: string;
  /**
   * Which shape to take.
   *
   * `sidebar` is ~300px of rail view: the filter boxes wrap, the author column
   * goes, and the commit detail sits *under* the list instead of beside it.
   * `tab` is the full width of the centre pane, two columns. A prop and not a
   * container query — the two layouts differ in what they show, not only in how
   * it is arranged, and this way the choice is one the caller can be read to
   * make.
   */
  layout?: "sidebar" | "tab";
  /**
   * Show one range — `from..to` — instead of the whole repo.
   *
   * What a pull opens: the same list, the same graph and the same per-file
   * patches, walking only the commits HEAD moved over. The branch picker goes
   * with it, since the range already is the starting point, and the message,
   * author and path boxes stay: "which of these touched the migrations" is a
   * fair question to ask of what just arrived.
   */
  range?: LogRange;
  /** One line above the list saying what the range is. Range mode only. */
  rangeNote?: string;
  /** Open a patch in a tab of its own. */
  onShowDiff: (title: string, patch: string) => void;
  /** Open the working-tree copy of a path in an editor tab. */
  onOpenFile: (path: string) => void;
  /** Open the same history as a full-width tab. Sidebar layout only. */
  onOpenInTab?: () => void;
  /**
   * Bumped when something outside this pane wrote to the repo — a commit from
   * the sidebar, a pull from the status bar — so the list is not left
   * describing a HEAD that has moved on.
   */
  refreshToken?: number;
  /**
   * Whether this tab is the one on screen. History tabs stay mounted while
   * hidden, the same as file tabs, so that a page loaded, a filter typed and a
   * commit selected all survive a switch to a chat and back. What must not
   * survive is the reading: a hidden pane runs no git.
   */
  visible?: boolean;
}

/** Commits per request. A page rather than the lot: a big repo has millions. */
const PAGE = 200;

/** Keystrokes settle before a filter re-runs the log. */
const DEBOUNCE_MS = 250;

/** Row height in px. Must match `.history-row` in the stylesheet: the graph is
 *  drawn to it, and a row taller than its SVG would break every line in two. */
const ROW_HEIGHT = 24;

/**
 * Horizontal pitch of one graph lane, and how many lanes get drawn.
 *
 * Both are per layout because both are a share of the row's width: at rail
 * width a ten-lane graph is a third of the pane spent on lines, and the subject
 * is what the eye is actually down here for. Beyond the cap the graph is
 * clipped, not re-laid-out — the lane a commit is in stays the lane it is in,
 * so scrolling does not shuffle the columns.
 */
const LANE_WIDTH = { sidebar: 11, tab: 14 } as const;
const MAX_LANES = { sidebar: 6, tab: 10 } as const;

/**
 * Ref chips a row draws before the rest become a `+N`.
 *
 * A commit at the tip of a branch that has been pushed carries three refs
 * before anyone has tagged it, and at rail width three chips *are* the row.
 * One chip, plus a count that names the others on hover, still says which
 * commit this is.
 */
const REF_CHIPS = { sidebar: 1, tab: 3 } as const;

/** Changed files rendered for one commit; the rest are counted, not listed. */
const FILE_LIMIT = 500;

/**
 * Centre of a lane, in the graph column's own coordinates.
 *
 * Lanes past the cap are drawn in the last one rather than off the edge: a row
 * whose node fell outside the SVG used to render as a subject with no dot
 * beside it, which reads as a bug rather than as a graph that ran out of room.
 */
const laneX = (lane: number, pitch: number, cap: number): number =>
  Math.min(lane, cap - 1) * pitch + pitch / 2;

/**
 * One edge as an SVG path.
 *
 * A `pass` spans the row, an `in` stops at the node's centre and an `out`
 * starts there. The curves are cubics with their control points on the vertical,
 * which is what makes a branch leave its parent as a bend rather than a corner.
 */
function edgePath(edge: GraphEdge, pitch: number, cap: number): string {
  const mid = ROW_HEIGHT / 2;
  const from = laneX(edge.from, pitch, cap);
  const to = laneX(edge.to, pitch, cap);
  if (edge.kind === "pass") return `M ${from} 0 L ${to} ${ROW_HEIGHT}`;
  if (edge.kind === "in") {
    if (from === to) return `M ${from} 0 L ${to} ${mid}`;
    return `M ${from} 0 C ${from} ${mid * 0.7}, ${to} ${mid * 0.3}, ${to} ${mid}`;
  }
  if (from === to) return `M ${from} ${mid} L ${to} ${ROW_HEIGHT}`;
  return `M ${from} ${mid} C ${from} ${mid * 1.3}, ${to} ${mid * 1.7}, ${to} ${ROW_HEIGHT}`;
}

/** The lane column for one row: its lines, and its commit's node. */
const GraphCell = memo(function GraphCell({
  row,
  pitch,
  cap,
}: {
  row: GraphRow;
  pitch: number;
  cap: number;
}) {
  const width = Math.min(row.lanes, cap) * pitch;
  return (
    <svg
      className="graph-cell"
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      aria-hidden="true"
    >
      {row.edges.map((edge, index) => (
        <path
          key={index}
          className="graph-edge"
          d={edgePath(edge, pitch, cap)}
          style={{ stroke: `var(--graph-${edge.color + 1})` }}
        />
      ))}
      <circle
        className="graph-node"
        cx={laneX(row.lane, pitch, cap)}
        cy={ROW_HEIGHT / 2}
        r={pitch < 13 ? 3 : 3.5}
        style={{ stroke: `var(--graph-${row.color + 1})` }}
      />
    </svg>
  );
});

/**
 * One ref, coloured by what it is.
 *
 * The kind is an attribute rather than a class so the stylesheet keeps the
 * whole palette in one place: a local branch, the one that is checked out, a
 * tag and a remote-tracking branch are four colours the theme picks, not four
 * spellings of `ref-chip`.
 */
const RefChip = memo(function RefChip({ chip }: { chip: CommitRef }) {
  return (
    <span className="ref-chip" data-kind={chip.kind} data-head={chip.kind === "head"} title={chip.full}>
      {chip.label}
    </span>
  );
});

/**
 * Compact age — `2h`, `3d`, `1y` — matching the Source Control pane's column.
 *
 * A local copy of the same six lines that pane has: the rail view is ~300px
 * wide and a `31 Aug 14:02` stamp is 60px of it, which is the difference
 * between reading a subject and reading half of one.
 */
function relativeAge(unixSeconds: number): string {
  const seconds = Math.max(0, Date.now() / 1000 - unixSeconds);
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d`;
  if (seconds < 2629800) return `${Math.floor(seconds / 604800)}w`;
  if (seconds < 31557600) return `${Math.floor(seconds / 2629800)}mo`;
  return `${Math.floor(seconds / 31557600)}y`;
}

/** `31 Aug 14:02` this year, `31 Aug 2024` before it. */
function formatWhen(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  const day = date.toLocaleDateString(undefined, { day: "2-digit", month: "short" });
  return date.getFullYear() === new Date().getFullYear()
    ? `${day} ${date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
    : `${day} ${date.getFullYear()}`;
}

/** Full stamp for the detail pane and the row tooltips. */
const formatStamp = (unixSeconds: number): string =>
  new Date(unixSeconds * 1000).toLocaleString();

/** git's status letter, spelled out for the column's tooltip. */
function statusName(status: string): string {
  switch (status.charAt(0)) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "type changed";
    default:
      return "modified";
  }
}

/**
 * The repository's history, at the width the graph needs.
 *
 * The one commit list in the app: every commit on every branch, the lanes
 * between them, and — for the selected one — its message, its committer and the
 * files it touched, each of which opens as its own patch rather than as a slice
 * of a `git show` that had forty other files in it.
 *
 * Reads only. Nothing here rewrites history or moves a ref; committing,
 * checking out and merging stay in the Source Control pane, where the working
 * tree they act on is also on screen.
 */
export const HistoryPane = memo(function HistoryPane({
  cwd,
  layout = "tab",
  range,
  rangeNote,
  onShowDiff,
  onOpenFile,
  onOpenInTab,
  refreshToken = 0,
  visible = true,
}: HistoryPaneProps) {
  const menu = useMenu();
  const [commits, setCommits] = useState<Commit[]>([]);
  const [branches, setBranches] = useState<BranchList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  /** Range mode: what the whole range changed, one row per file. */
  const [rangeFiles, setRangeFiles] = useState<CommitFile[] | null>(null);
  const [rangeFilesError, setRangeFilesError] = useState<string | null>(null);
  const [rangeFilesOpen, setRangeFilesOpen] = useState(true);

  /** What the boxes hold, and — one debounce later — what git was asked. */
  const [draft, setDraft] = useState<LogFilter>({});
  const [filter, setFilter] = useState<LogFilter>({});
  const [branch, setBranch] = useState("");

  const listRef = useRef<HTMLDivElement>(null);
  /** Discards the answer to a query a later one has already replaced. */
  const queryId = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setFilter(draft), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft]);

  // A repo switch is a different history, not a filtered one.
  useEffect(() => {
    setDraft({});
    setFilter({});
    setBranch("");
    setSelected(null);
    setDetail(null);
  }, [cwd]);

  const query = useMemo<LogFilter>(
    () => (range ? { ...filter, range } : { ...filter, branch }),
    [filter, branch, range],
  );

  /** A range is its own starting point, so `--all` has nothing to add to it. */
  const allBranches = range === undefined && branch === "";

  const load = useCallback(async (limit: number) => {
    const id = (queryId.current += 1);
    setLoading(true);
    try {
      // `allBranches` is false when a branch is picked: the branch *is* the
      // starting point then, and `--all` would widen it straight back out.
      const page = await gitLog(cwd, limit, 0, allBranches, query);
      if (queryId.current !== id) return;
      setCommits(page);
      setMore(page.length === limit);
      setError(null);
      setSelected((current) =>
        current !== null && page.some((commit) => commit.sha === current)
          ? current
          : (page[0]?.sha ?? null),
      );
    } catch (e) {
      if (queryId.current !== id) return;
      setCommits([]);
      setMore(false);
      setError(String(e));
    } finally {
      if (queryId.current === id) setLoading(false);
    }
  }, [cwd, allBranches, query]);

  const loadMore = useCallback(async () => {
    const id = (queryId.current += 1);
    setLoading(true);
    try {
      const page = await gitLog(cwd, PAGE, commits.length, allBranches, query);
      if (queryId.current !== id) return;
      setCommits((current) => appendPage(current, page));
      // Off the page as git sent it: one that overlapped is still a full page,
      // with more history behind it.
      setMore(page.length === PAGE);
    } catch (e) {
      if (queryId.current === id) setError(String(e));
    } finally {
      if (queryId.current === id) setLoading(false);
    }
  }, [cwd, allBranches, query, commits.length]);

  /**
   * One key per distinct query. Re-reading is keyed on the key changing rather
   * than on the effect running, so being switched to and away from a dozen
   * times costs a dozen nothings — and a filter typed while the tab was hidden
   * is still picked up the moment it comes back.
   *
   * In two halves, because they mean different things: another repo or filter is
   * another history, while a token is the same one read again, which keeps the
   * pages already loaded.
   */
  const historyKey = useMemo(() => JSON.stringify({ cwd, query }), [cwd, query]);
  const tokenKey = `${refreshToken}|${reloadToken}`;
  const loadedKey = useRef<{ history: string; token: string } | null>(null);
  const loadedCount = useRef(0);
  loadedCount.current = commits.length;
  useEffect(() => {
    if (!visible || cwd === "") return;
    const sameHistory = loadedKey.current?.history === historyKey;
    if (sameHistory && loadedKey.current?.token === tokenKey) return;
    loadedKey.current = { history: historyKey, token: tokenKey };
    void load(reloadLimit(PAGE, loadedCount.current, sameHistory));
  }, [visible, historyKey, tokenKey, cwd, load]);

  useEffect(() => {
    if (!visible || cwd === "") return;
    let live = true;
    gitBranchList(cwd)
      .then((list) => live && setBranches(list))
      .catch(() => live && setBranches(null));
    return () => {
      live = false;
    };
  }, [cwd, visible, refreshToken, reloadToken]);

  // A range's net file list is one `git diff`, read when the range is shown.
  // Keyed on the two ends rather than the object, which the caller rebuilds.
  const rangeFrom = range?.from;
  const rangeTo = range?.to;
  useEffect(() => {
    if (rangeFrom === undefined || rangeTo === undefined) {
      setRangeFiles(null);
      return;
    }
    if (!visible) return;
    let live = true;
    setRangeFilesError(null);
    gitRangeFiles(cwd, { from: rangeFrom, to: rangeTo })
      .then((files) => live && setRangeFiles(files))
      .catch((e) => {
        if (!live) return;
        setRangeFiles(null);
        setRangeFilesError(String(e));
      });
    return () => {
      live = false;
    };
  }, [cwd, rangeFrom, rangeTo, visible, refreshToken, reloadToken]);

  const rangeTotals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of rangeFiles ?? []) {
      additions += file.additions ?? 0;
      deletions += file.deletions ?? 0;
    }
    return { additions, deletions };
  }, [rangeFiles]);

  // The detail is a second git call, so it follows the selection rather than
  // riding along with the log: a page of 200 commits would otherwise be 200
  // `git show`s to render a list nobody has clicked in yet.
  useEffect(() => {
    if (!visible || selected === null) {
      if (selected === null) setDetail(null);
      return;
    }
    let live = true;
    setDetailError(null);
    gitCommitDetail(cwd, selected)
      .then((next) => {
        if (live) setDetail(next);
      })
      .catch((e) => {
        if (!live) return;
        setDetail(null);
        setDetailError(String(e));
      });
    return () => {
      live = false;
    };
  }, [cwd, selected, visible]);

  // A message, author or path filter returns commits with the history between
  // them left out, and those are a list, not a graph. See `breaksAncestry`.
  const graph = useMemo(
    () => (breaksAncestry(filter) ? layoutList(commits) : layoutGraph(commits)),
    [commits, filter],
  );
  const pitch = LANE_WIDTH[layout];
  const cap = MAX_LANES[layout];
  const graphWidth = useMemo(
    () => Math.min(Math.max(1, ...graph.map((row) => row.lanes)), cap) * pitch,
    [graph, cap, pitch],
  );

  /**
   * The refs each commit shows, and the ones it collapses into a `+N`.
   *
   * Keyed off the branch list as well as the commits: until it has loaded,
   * `origin/feat/x` and `feat/x` are told apart by a slash, and when it arrives
   * the chips recolour to what they actually are.
   */
  const rowRefs = useMemo(
    () =>
      commits.map((commit) =>
        collapseRefs(describeRefs(commit.refs, branches?.remote), REF_CHIPS[layout]),
      ),
    [commits, branches, layout],
  );

  const openWholePatch = useCallback(
    async (commit: Commit) => {
      try {
        onShowDiff(`${commit.shortSha} ${commit.subject}`, await gitShow(cwd, commit.sha));
      } catch (e) {
        onShowDiff(commit.shortSha, String(e));
      }
    },
    [cwd, onShowDiff],
  );

  const openFilePatch = useCallback(
    async (sha: string, shortSha: string, path: string) => {
      try {
        const patch = await gitShowFile(cwd, sha, path);
        onShowDiff(`${shortSha} ${path}`, patch || `${path}\n\n(no textual diff)`);
      } catch (e) {
        onShowDiff(`${shortSha} ${path}`, String(e));
      }
    },
    [cwd, onShowDiff],
  );

  /** A file's net patch across the whole range, named by both ends. */
  const openRangePatch = useCallback(
    async (file: CommitFile) => {
      if (rangeFrom === undefined || rangeTo === undefined) return;
      const title = `${rangeFrom.slice(0, 7)}..${rangeTo.slice(0, 7)} ${file.path}`;
      try {
        const patch = await gitRangeFile(
          cwd,
          { from: rangeFrom, to: rangeTo },
          file.path,
          file.originalPath,
        );
        onShowDiff(title, patch || `${file.path}\n\n(no textual diff)`);
      } catch (e) {
        onShowDiff(title, String(e));
      }
    },
    [cwd, rangeFrom, rangeTo, onShowDiff],
  );

  /** Move the selection by `step` rows, keeping the new one in view. */
  const move = useCallback(
    (step: number) => {
      setSelected((current) => {
        const at = commits.findIndex((commit) => commit.sha === current);
        const next = Math.min(Math.max(at + step, 0), commits.length - 1);
        const commit = commits[next];
        if (!commit) return current;
        listRef.current
          ?.querySelector(`[data-sha="${commit.sha}"]`)
          ?.scrollIntoView({ block: "nearest" });
        return commit.sha;
      });
    },
    [commits],
  );

  const commitMenu = useCallback(
    (commit: Commit): MenuEntry[] => [
      { label: "View Whole Patch", run: () => void openWholePatch(commit) },
      "separator",
      { label: "Copy Commit Hash", run: () => void copyText(commit.sha) },
      { label: "Copy Subject", run: () => void copyText(commit.subject) },
      {
        label: "Copy Author",
        run: () => void copyText(`${commit.author} <${commit.authorEmail}>`),
      },
      "separator",
      {
        label: "Filter to this Author",
        run: () => setDraft((current) => ({ ...current, author: commit.author })),
      },
    ],
    [openWholePatch],
  );

  const fileMenu = useCallback(
    (file: CommitFile): MenuEntry[] => {
      const absolute = `${cwd}/${file.path}`;
      return [
        {
          label: "Open File",
          run: () => onOpenFile(absolute),
        },
        {
          label: "Filter History to this File",
          run: () => setDraft((current) => ({ ...current, path: file.path })),
        },
        "separator",
        { label: "Copy Path", run: () => void copyText(file.path) },
        { label: "Reveal in File Manager", run: () => void revealPath(absolute) },
      ];
    },
    [cwd, onOpenFile],
  );

  const filterBox = (
    key: "text" | "author" | "path",
    placeholder: string,
    title: string,
  ) => (
    <label className="history-filter" title={title}>
      <input
        className="history-input"
        placeholder={placeholder}
        value={draft[key] ?? ""}
        spellCheck={false}
        onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))}
      />
      {(draft[key] ?? "") !== "" && (
        <button
          className="icon-button history-clear"
          title={`Clear ${placeholder.toLowerCase()}`}
          onClick={() => setDraft((current) => ({ ...current, [key]: "" }))}
        >
          <ClearIcon />
        </button>
      )}
    </label>
  );

  /** One changed file, the same row in a commit's detail and a range's summary. */
  const fileRow = (file: CommitFile, open: () => void) => (
    <div
      key={`${file.status}:${file.path}`}
      className="history-file"
      onClick={open}
      onContextMenu={(event) => menu.openContextMenu(event, fileMenu(file))}
      title={`${statusName(file.status)}: ${file.originalPath ? `${file.originalPath} → ` : ""}${file.path}`}
    >
      <span className="status-code" data-status={file.status.charAt(0)}>
        {file.status.charAt(0)}
      </span>
      <span className="history-file-name">{baseName(file.path)}</span>
      <span className="history-file-dir">{parentDir(file.path)}</span>
      {file.additions === null ? (
        <span className="history-binary">binary</span>
      ) : (
        <span className="history-counts">
          <span className="added">+{file.additions}</span>
          <span className="removed">−{file.deletions ?? 0}</span>
        </span>
      )}
    </div>
  );

  const rangeShown = rangeFiles?.slice(0, FILE_LIMIT) ?? [];
  const rangeHidden = (rangeFiles?.length ?? 0) - rangeShown.length;

  const shown = detail?.files.slice(0, FILE_LIMIT) ?? [];
  const hidden = (detail?.files.length ?? 0) - shown.length;

  return (
    <div className="history-pane" data-layout={layout}>
      {/* The tab has the strip above it to say what it is; the rail view has
          nothing, and every other rail view has a header. */}
      {layout === "sidebar" && (
        <div className="pane-header">
          <HistoryIcon />
          <span className="pane-title">Git History</span>
          <div className="actions">
            {onOpenInTab && (
              <button
                className="toggle-button icon-button"
                title="Open this history in a full-width tab"
                onClick={onOpenInTab}
              >
                <ExpandIcon />
              </button>
            )}
            <button
              className="toggle-button icon-button"
              title="Reload history"
              disabled={loading}
              onClick={() => setReloadToken((token) => token + 1)}
            >
              <RefreshIcon />
            </button>
          </div>
        </div>
      )}
      <div className="history-filters">
        {filterBox("text", "Message", "Commits whose message contains this text")}
        {filterBox("author", "Author", "Commits by an author whose name or email contains this")}
        {filterBox("path", "Path", "Commits that touched this path, relative to the repo root")}
        {range === undefined && (
          <select
            className="history-branch"
            value={branch}
            title="Which refs the history is walked from"
            onChange={(event) => setBranch(event.target.value)}
          >
            <option value="">All branches</option>
            {branches?.local.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            {branches?.remote.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        {layout === "tab" && (
          <button
            className="toggle-button icon-button"
            title="Reload history"
            disabled={loading}
            onClick={() => setReloadToken((token) => token + 1)}
          >
            <RefreshIcon />
          </button>
        )}
      </div>

      {rangeNote !== undefined && (
        <div className="history-range" title={range && `${range.from}..${range.to}`}>
          {rangeNote}
        </div>
      )}

      {/* What the range changed as a whole, above the commits that did it: the
          first question after a pull is "what is different now", and walking
          the commits one detail at a time was the only way to answer it. */}
      {range !== undefined && (rangeFiles !== null || rangeFilesError !== null) && (
        <div className="history-range-files" data-open={rangeFilesOpen}>
          <button
            className="history-range-files-head"
            aria-expanded={rangeFilesOpen}
            onClick={() => setRangeFilesOpen((open) => !open)}
          >
            <span className="twisty">{rangeFilesOpen ? "▾" : "▸"}</span>
            {rangeFiles !== null && (
              <>
                <span>
                  {rangeFiles.length} file{rangeFiles.length === 1 ? "" : "s"} changed
                </span>
                <span className="history-counts">
                  <span className="added">+{rangeTotals.additions}</span>
                  <span className="removed">−{rangeTotals.deletions}</span>
                </span>
              </>
            )}
            {rangeFilesError !== null && <span>Files changed</span>}
          </button>
          {rangeFilesOpen && (
            <div className="history-range-files-list">
              {rangeFilesError !== null && (
                <div className="empty-note history-error">{rangeFilesError}</div>
              )}
              {rangeFiles !== null && rangeFiles.length === 0 && (
                <div className="empty-note">
                  No net change: the commits below cancel each other out.
                </div>
              )}
              {rangeShown.map((file) => fileRow(file, () => void openRangePatch(file)))}
              {rangeHidden > 0 && (
                <div className="empty-note">
                  {rangeHidden} more file{rangeHidden === 1 ? "" : "s"} not listed.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="history-body">
        <div
          className="history-list"
          ref={listRef}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            }
          }}
        >
          {error !== null && <div className="empty-note history-error">{error}</div>}
          {error === null && commits.length === 0 && !loading && (
            <div className="empty-note">No commits match.</div>
          )}
          {commits.map((commit, index) => (
            <div
              key={commit.sha}
              className="history-row"
              data-sha={commit.sha}
              data-selected={selected === commit.sha}
              onClick={() => setSelected(commit.sha)}
              onDoubleClick={() => void openWholePatch(commit)}
              onContextMenu={(event) => {
                setSelected(commit.sha);
                menu.openContextMenu(event, commitMenu(commit));
              }}
              title={`${commit.sha}\n${commit.author} <${commit.authorEmail}>\n${formatStamp(commit.timestamp)}`}
            >
              <span className="history-graph" style={{ width: graphWidth }}>
                {graph[index] && <GraphCell row={graph[index]} pitch={pitch} cap={cap} />}
              </span>
              {/* Chips are allowed a share of the row and no more: the subject
                  is what distinguishes one commit from the next, and a branch
                  name long enough to hide it hides it on every row it is on. */}
              {(rowRefs[index]?.shown.length ?? 0) > 0 && (
                <span className="history-refs">
                  {rowRefs[index].shown.map((chip) => (
                    <RefChip key={chip.full} chip={chip} />
                  ))}
                  {rowRefs[index].hidden.length > 0 && (
                    <span
                      className="ref-chip"
                      data-kind="more"
                      title={rowRefs[index].hidden.map((chip) => chip.full).join("\n")}
                    >
                      +{rowRefs[index].hidden.length}
                    </span>
                  )}
                </span>
              )}
              <span className="subject">{commit.subject}</span>
              {layout === "tab" && <span className="history-author">{commit.author}</span>}
              {/* The hash is in the tooltip, in the detail below and in the
                  context menu; at rail width it is 50px the subject wants. */}
              {layout === "tab" && <span className="sha">{commit.shortSha}</span>}
              <span className="when">
                {layout === "tab" ? formatWhen(commit.timestamp) : relativeAge(commit.timestamp)}
              </span>
            </div>
          ))}
          {more && (
            <button className="history-more" disabled={loading} onClick={() => void loadMore()}>
              {loading ? "Loading…" : `Load ${PAGE} more`}
            </button>
          )}
        </div>

        <div className="history-detail">
          {detailError !== null && <div className="empty-note history-error">{detailError}</div>}
          {detail === null && detailError === null && (
            <div className="empty-note">Select a commit.</div>
          )}
          {detail !== null && (
            <>
              <div className="history-detail-head">
                <span className="sha">{detail.commit.shortSha}</span>
                {/* Every one of them here: the detail is where a row's `+2`
                    gets read, and it has the room to wrap. */}
                {describeRefs(detail.commit.refs, branches?.remote).map((chip) => (
                  <RefChip key={chip.full} chip={chip} />
                ))}
                <button
                  className="toggle-button"
                  title="Open every file this commit touched as one patch"
                  onClick={() => void openWholePatch(detail.commit)}
                >
                  Whole patch
                </button>
              </div>

              <div className="history-message selectable">
                <div className="history-subject">{detail.commit.subject}</div>
                {detail.body !== "" && <pre className="history-body-text">{detail.body}</pre>}
              </div>

              <div className="history-people">
                <div>
                  <span className="history-label">Author</span>
                  {detail.commit.author} &lt;{detail.commit.authorEmail}&gt;
                  <span className="when"> {formatStamp(detail.commit.timestamp)}</span>
                </div>
                {/* Only when it differs: on the overwhelming majority of
                    commits the committer is the author, and a line repeating
                    the one above it is a line spent saying nothing. */}
                {(detail.committerEmail !== detail.commit.authorEmail ||
                  detail.commitTimestamp !== detail.commit.timestamp) && (
                  <div>
                    <span className="history-label">Committer</span>
                    {detail.committer} &lt;{detail.committerEmail}&gt;
                    <span className="when"> {formatStamp(detail.commitTimestamp)}</span>
                  </div>
                )}
                {detail.commit.parents.length > 1 && (
                  <div>
                    <span className="history-label">Merge</span>
                    {detail.commit.parents.map((parent) => parent.slice(0, 8)).join(" + ")}
                  </div>
                )}
              </div>

              <div className="history-files-head">
                {detail.files.length} file{detail.files.length === 1 ? "" : "s"} changed
              </div>
              {detail.files.length === 0 && (
                <div className="empty-note">
                  Nothing, as far as the first parent is concerned.
                </div>
              )}
              {shown.map((file) =>
                fileRow(file, () =>
                  void openFilePatch(detail.commit.sha, detail.commit.shortSha, file.path),
                ),
              )}
              {hidden > 0 && (
                <div className="empty-note">
                  {hidden} more file{hidden === 1 ? "" : "s"} not listed. Open the whole patch to
                  see them.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
});
