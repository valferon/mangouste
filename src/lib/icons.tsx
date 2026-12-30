import type { HTMLAttributes, SVGProps } from "react";
import type { SessionStatus } from "./types";

/**
 * Inline SVG glyphs, sized in `em` so they track the text they sit beside and
 * painted in `currentColor` so they inherit whatever the surrounding pane sets.
 *
 * Hand-drawn rather than pulled from an icon font: the app ships no webfonts,
 * and a dependency-free module keeps the bundle a single JS file.
 */
type IconProps = SVGProps<SVGSVGElement>;

/** A glyph keeps its own class and takes the caller's on top, so a per-site rule
 *  (`.recap-glyph`) can retune one placement without losing the shared one. */
const cx = (own: string, extra?: string) => (extra ? `${own} ${extra}` : own);

function Icon({ children, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className ? `icon ${className}` : "icon"}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Explorer glyph: a document in front of the folder it lives in. */
export function FilesIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M1.8 12.5V3.2h3.4l1.2 1.6h3.8v2" />
      <path d="M9.2 6.5h2.6L14.2 9v4.5a.8.8 0 0 1-.8.8H8.4a.8.8 0 0 1-.8-.8V7.3a.8.8 0 0 1 .8-.8Z" />
      <path d="M11.6 6.6V9h2.4" />
    </Icon>
  );
}

/** Source-control glyph: a side branch curving back into the trunk. */
export function SourceControlIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="5" cy="3" r="1.9" />
      <circle cx="5" cy="13" r="1.9" />
      <circle cx="11.5" cy="3" r="1.9" />
      <path d="M5 4.9v6.2" />
      <path d="M11.5 4.9v1.3a3 3 0 0 1-3 3H6.9" />
    </Icon>
  );
}

/**
 * Find-and-replace glyph for the rail: a magnifier over the arrow that puts
 * something back. Distinct from `SearchIcon`, which filters a list in place and
 * changes nothing.
 */
export function FindReplaceIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6.2" cy="6.2" r="3.9" />
      <path d="M9.1 9.1l2.4 2.4" />
      <path d="M9.4 14h4.2M13.6 14l-1.5-1.5M13.6 14l-1.5 1.5" />
    </Icon>
  );
}

/** Branch glyph for the current-HEAD chip. */
export function BranchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="4.5" cy="3.5" r="1.9" />
      <circle cx="4.5" cy="12.5" r="1.9" />
      <circle cx="11.5" cy="8" r="1.9" />
      <path d="M4.5 5.4v5.2" />
      <path d="M9.6 8H7.5a3 3 0 0 1-3-3" />
    </Icon>
  );
}

/** Stage: a plus, matching the VSCode SCM row action. */
export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 3.5v9" />
      <path d="M3.5 8h9" />
    </Icon>
  );
}

/** Unstage: a minus. */
export function MinusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 8h9" />
    </Icon>
  );
}

/** Discard: an anticlockwise arrow back to the last committed state. */
export function DiscardIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 8a5 5 0 1 0 1.6-3.7" />
      <path d="M3 3v3h3" />
    </Icon>
  );
}

/** Commit: a tick, for the commit button. */
export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </Icon>
  );
}

/** Pull: an arrow down into a line. */
export function PullIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.5v8" />
      <path d="M4.8 7.3 8 10.5l3.2-3.2" />
      <path d="M3 13.5h10" />
    </Icon>
  );
}

/** Push: an arrow up out of a line. */
export function PushIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 13.5v-8" />
      <path d="M4.8 8.7 8 5.5l3.2 3.2" />
      <path d="M3 2.5h10" />
    </Icon>
  );
}

/** Fetch: two arrows chasing each other round a circle. Distinct from
    `RefreshIcon`, which re-reads local state rather than talking to a remote. */
export function FetchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M13.2 7.2A5.3 5.3 0 0 0 3.8 4.6" />
      <path d="M2.8 8.8a5.3 5.3 0 0 0 9.4 2.6" />
      <path d="M3.6 2v2.7h2.7" />
      <path d="M12.4 14v-2.7H9.7" />
    </Icon>
  );
}

/** Download: an arrow into a tray. The update chip and its sheet's action. */
export function DownloadIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2v7.4" />
      <path d="M4.8 6.6 8 9.8l3.2-3.2" />
      <path d="M2.8 11.4v1.4a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.4" />
    </Icon>
  );
}

/** Merge: a side branch joining the trunk from above. */
export function MergeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="4.5" cy="3.5" r="1.9" />
      <circle cx="11.5" cy="3.5" r="1.9" />
      <circle cx="4.5" cy="12.5" r="1.9" />
      <path d="M4.5 5.4v5.2" />
      <path d="M11.5 5.4v1.1a3 3 0 0 1-3 3H6.4" />
    </Icon>
  );
}

/** A commit: one node on the history line. */
export function CommitIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2.6" />
      <path d="M1 8h4.4M10.6 8H15" />
    </Icon>
  );
}

/** History: a clock with its hands set, over the arrow of a rewind. */
export function HistoryIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.7 8a5.3 5.3 0 1 0 1.6-3.8" />
      <path d="M2.6 2.2v2.6h2.6" />
      <path d="M8 5.2V8l2 1.4" />
    </Icon>
  );
}

/** Open wider: a box with an arrow leaving its corner. */
export function ExpandIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7.5 2.5H2.5v11h11v-5" />
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5L8 8" />
    </Icon>
  );
}

/** Refresh, replacing the ⟳ character in pane actions. */
export function RefreshIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M13.3 8a5.3 5.3 0 1 1-1.6-3.8" />
      <path d="M13.4 2.2v2.6h-2.6" />
    </Icon>
  );
}

/** Prompts rail glyph: a bolt, for a message sent in one click. */
export function QuickPromptsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.2 1.6L3.4 9h4.1l-.9 5.4L12.6 7H8.4z" />
    </Icon>
  );
}

/** Dashboard rail glyph: four tiles of uneven height, a board of panels. */
export function DashboardIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="2" width="5" height="7" rx="1" />
      <rect x="9" y="2" width="5" height="4" rx="1" />
      <rect x="2" y="11" width="5" height="3" rx="1" />
      <rect x="9" y="8" width="5" height="6" rx="1" />
    </Icon>
  );
}

/** Settings rail glyph: a cog, eight teeth around a hub. */
export function SettingsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M3.5 12.5l1.3-1.3M11.2 4.8l1.3-1.3" />
      <circle cx="8" cy="8" r="4.4" />
    </Icon>
  );
}

/** Terminal rail glyph: a prompt chevron and cursor inside a window. */
export function TerminalIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.4" />
      <path d="M4.6 6.2L6.8 8l-2.2 1.8" />
      <path d="M8.4 10.2h3" />
    </Icon>
  );
}

/** Remote control: a phone with signal arcs off its corner. */
export function RemoteControlIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.6" y="4.6" width="6.4" height="9.6" rx="1.2" />
      <path d="M5.2 12.2h1.2" />
      <path d="M10.6 4.4a2.6 2.6 0 0 1 1.6 2.4M11.4 1.8a5.2 5.2 0 0 1 3.4 4.9" />
    </Icon>
  );
}

/** Clock, for a prompt that runs on a schedule. */
export function ClockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.6V8l2.4 1.6" />
    </Icon>
  );
}

/** Pause: a scheduled prompt kept, but not run. */
export function PauseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.6 3.6v8.8M10.4 3.6v8.8" />
    </Icon>
  );
}

/** Resume: the other half of pause, and not "run now", which is the plane. */
export function ResumeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 3.2l7.4 4.8L5 12.8z" />
    </Icon>
  );
}

/** Send: a paper plane, for a prompt that goes as soon as it is clicked. */
export function SendIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14.2 1.8L1.8 6.9l5 2.3 2.3 5z" />
      <path d="M14.2 1.8L6.8 9.2" />
    </Icon>
  );
}

/** Paste into the composer: a clipboard with an arrow going down into it. */
export function PasteIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.2 2.8H4a.8.8 0 0 0-.8.8v10a.8.8 0 0 0 .8.8h8a.8.8 0 0 0 .8-.8v-10a.8.8 0 0 0-.8-.8h-1.2" />
      <path d="M5.8 1.6h4.4v2.2H5.8z" />
      <path d="M8 6.2v5M6.1 9.4L8 11.2l1.9-1.8" />
    </Icon>
  );
}

/** Bin, for deleting something that is not a file or a change. */
export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.8 4.2h10.4M6.2 4.2V2.6h3.6v1.6" />
      <path d="M4.2 4.2l.7 9.2a.9.9 0 0 0 .9.8h4.4a.9.9 0 0 0 .9-.8l.7-9.2" />
      <path d="M6.7 6.8v4.6M9.3 6.8v4.6" />
    </Icon>
  );
}

/** Pencil, for inline rename affordances. */
export function PencilIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.9 3.1l3 3L5.4 13.5l-3.7.7.7-3.7z" />
      <path d="M11.6 1.4l3 3" />
    </Icon>
  );
}

/** Repo group header marker: a window with a stand, as the plugin draws it. */
export function RepoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="1.8" y="2.6" width="12.4" height="8.4" rx="1.6" />
      <path d="M6.4 13.4h3.2" />
    </Icon>
  );
}

/** Chevron marking the repo the other panes are currently loaded with. */
export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 3.5 10.5 8 6 12.5" />
    </Icon>
  );
}

export function ArchiveIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="2.8" width="12" height="3" rx="1" />
      <path d="M3.2 5.8v6.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.8" />
      <path d="M6.4 8.6h3.2" />
    </Icon>
  );
}

export function UnarchiveIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="2.8" width="12" height="3" rx="1" />
      <path d="M3.2 5.8v6.4a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.8" />
      <path d="M8 12V8m0 0L6.2 9.8M8 8l1.8 1.8" />
    </Icon>
  );
}

/**
 * Pinned: a push-pin, and the one glyph in the rail drawn filled — a pin is a
 * standing decision rather than a state the transcript reports, so it has to
 * read differently from the status shapes beside it.
 */
export function PinIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M9.6 1.9 14.1 6.4l-1.7.6a3 3 0 0 0-1.4 1l-1.3 1.7.6 1.4-3-.1-4 3.1 2.4-4.4-.1-2.7 1.4.6 1.7-1.3a3 3 0 0 0 1-1.4Z"
        fill="currentColor"
      />
    </Icon>
  );
}

/** Unpin: the same pin, hollow and struck through. */
export function UnpinIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.6 1.9 14.1 6.4l-1.7.6a3 3 0 0 0-1.4 1l-1.3 1.7.6 1.4-3-.1-4 3.1 2.4-4.4-.1-2.7 1.4.6 1.7-1.3a3 3 0 0 0 1-1.4Z" />
      <path d="M2.2 13.8 13.8 2.2" />
    </Icon>
  );
}

/** Magnifier for the sessions filter box. */
/**
 * Recap glyph: a page with an account written on it.
 *
 * Deliberately not a list glyph — the sidebar already spends `▸`/`▾` on the
 * fan-out, and a second list-shaped affordance next to it reads as more of the
 * same thing rather than as a different question.
 */
export function RecapIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.6 2.4h8.8v11.2H3.6z" />
      <path d="M5.8 5.4h4.4M5.8 8h4.4M5.8 10.6h2.6" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6.8" cy="6.8" r="4.3" />
      <path d="M10 10l3.4 3.4" />
    </Icon>
  );
}

/** Clears the filter box. */
export function ClearIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

/** Escalation control: search the transcripts themselves, not just their names. */
export function DeepSearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 3.2h7.2L13 6v6.8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
      <path d="M5.4 7.4h5.2M5.4 10h3.4" />
    </Icon>
  );
}

/** Toggle for the read flag: a filled dot reads as "unread" everywhere. */
export function UnreadToggleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.4" />
      <circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function ReadToggleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.4" />
    </Icon>
  );
}

/** Header action: clear the whole unread backlog. Mail's double check. */
export function MarkAllReadIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M1.6 8.6 4.6 11.6 9.8 5" />
      <path d="M8.2 10.4 9.4 11.6 14.6 5" />
    </Icon>
  );
}

/**
 * The moving half of `StatusGlyph`: a rail and a bead on it. Which way the bead
 * travels, how big it is and where the rail sits are all the stylesheet's, keyed
 * off `data-status`, so the two live states share this one element.
 */
function MotionGlyph({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span {...rest} className={className} aria-hidden="true">
      <span className="glyph-rail" />
      <span className="glyph-bead" />
    </span>
  );
}

/**
 * Session status, one glyph per state.
 *
 * Shape carries the meaning and colour only reinforces it, so the six states
 * stay apart for anyone who cannot separate the palette — and at the 13 px this
 * renders at, a silhouette is legible where a hue shift is not.
 *
 * The two states that are still moving are built from HTML spans rather than
 * SVG. Two reasons, and both are about being seen from across the rail. A hue
 * on a light ground can only be so loud — a more vivid colour on paper is a
 * lighter one, so chroma and contrast trade against each other — which leaves
 * mass and motion as the levers that actually carry: a filled bead puts far
 * more colour on screen than a 1.4 px stroke does. And the motion has to be a
 * real translation, which WebKitGTK will not reliably animate on an SVG child;
 * that is the same limitation that already makes the app rotate a whole <svg>
 * rather than a group inside one. A bead in an HTML span animates as written.
 */
export function StatusGlyph({ status, ...rest }: { status: SessionStatus } & IconProps) {
  const props = { ...rest, className: cx("status-glyph", rest.className), "data-status": status };
  // `rest` is typed for an <svg> because most states are one; the two that are
  // not take the same caller-supplied className and nothing else.
  const span = props as unknown as HTMLAttributes<HTMLSpanElement>;
  switch (status) {
    // A turn is in flight: a bead shuttling end to end along its rail, the way
    // a scanner head sweeps. Horizontal travel, so it reads as "going" rather
    // than as "waiting", and it is the only state that moves sideways.
    case "active":
      return <MotionGlyph {...span} />;
    // Blocked on you. A target, because this is the one state you must act on.
    case "awaiting":
      return (
        <Icon {...props}>
          <circle cx="8" cy="8" r="6.4" className="glyph-ring" />
          <circle cx="8" cy="8" r="3.4" />
          <circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" />
        </Icon>
      );
    // Ended cleanly, but you have not looked at it since: a bead bouncing on
    // its floor, squashing where it lands. Vertical against active's horizontal,
    // so the two live states are told apart by the axis they move on before the
    // colour is read at all.
    case "pendingReview":
      return <MotionGlyph {...span} />;
    // Ended cleanly and you have seen it.
    case "finished":
      return (
        <Icon {...props}>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M5.2 8.3 7.2 10.3 10.9 6" />
        </Icon>
      );
    // Went quiet mid-turn: ESC, a dead window, or an API error. Resumable.
    case "interrupted":
      return (
        <Icon {...props}>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 4.6v4" />
          <circle cx="8" cy="11.1" r="0.85" fill="currentColor" stroke="none" />
        </Icon>
      );
    // Nothing for over a day.
    default:
      return (
        <Icon {...props}>
          <circle cx="8" cy="8" r="6.2" strokeDasharray="2.6 2.4" />
        </Icon>
      );
  }
}

/**
 * A subagent fan-out. Deliberately not one of the five session shapes: a
 * subagent is a child of a row, not a sixth thing a session can be. The ring
 * animates while it works, matching the session glyphs above.
 */
export function SubagentGlyph({ running, ...rest }: { running: boolean } & IconProps) {
  const props = { ...rest, className: cx("subagent-glyph", rest.className), "data-running": running };
  return (
    <Icon {...props}>
      {running && <circle cx="8" cy="8" r="5.6" className="glyph-ring" />}
      <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/**
 * A backgrounded command. A shell prompt rather than a ring or a box: it is not
 * an agent and not a run — it is a command line the session let go of.
 */
export function BackgroundTaskGlyph(props: IconProps) {
  const merged = { ...props, className: cx("task-glyph", props.className) };
  return (
    <Icon {...merged}>
      <path d="M3.4 4.4 6.4 8l-3 3.6" />
      <path d="M8.4 11.6h4.2" />
    </Icon>
  );
}

/** A Workflow-tool run: the parent of a group of agent rows. */
export function WorkflowGlyph(props: IconProps) {
  const merged = { ...props, className: cx("workflow-glyph", props.className) };
  return (
    <Icon {...merged}>
      <rect x="2.2" y="2.2" width="5" height="5" rx="1.2" />
      <rect x="8.8" y="8.8" width="5" height="5" rx="1.2" />
      <path d="M4.7 7.6v2.1a1.6 1.6 0 0 0 1.6 1.6h2.2" />
    </Icon>
  );
}

/**
 * Brand mark: a mongoose in profile, tail curled over its back. Filled rather
 * than stroked like everything above — at the ~22px the titlebar gives it, a
 * line drawing of an animal turns to mush while a silhouette still reads. The
 * eye is punched out with `evenodd` so it picks up whatever sits behind it.
 */
export function MongooseLogo({ className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1.7em"
      height="1.7em"
      fill="currentColor"
      role="img"
      aria-label="mangouste"
      focusable="false"
      className={className ? `icon ${className}` : "icon"}
      {...rest}
    >
      <path
        fillRule="evenodd"
        d="M1.8 11.6C2.6 10.6 3.4 9.7 4.6 9.2C4.9 7.9 5.7 7.3 6.5 7.7C7 8 7.2 8.6 7.3 9.1C9.5 9.3 11.6 9.7 13.4 10.5C14.2 10.8 14.9 11 15.6 11C18.3 11 19.7 9.9 19.7 7.6C19.7 6.3 19.3 5.4 18.6 4.9C19.6 4.1 20.9 4.9 21.2 6.3C21.6 8.2 21.6 10.9 20 12.7C18.6 14.3 17.1 14.7 15.7 14.5C15.6 15.6 15.7 16.9 16 17.9C16.1 18.5 15 18.6 14.6 18.1C14.2 17 14.1 15.6 14.2 14.6C12.4 15 10.4 15 8.9 14.6C8.9 15.7 9.1 17 9.5 17.9C9.6 18.5 8.3 18.6 7.7 18.1C7.4 17 7.4 15.5 7.5 14.2C6.1 13.7 4.8 12.9 3.9 12C3.2 11.9 2.5 11.7 1.8 11.6ZM6.52 10.6a.72.72 0 1 1-1.44 0 .72.72 0 0 1 1.44 0Z"
      />
    </svg>
  );
}

/** Collapse-all: two rows folding in on the line between them. */
export function CollapseAllIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 8h11" />
      <path d="M5.6 4.6 8 2.2l2.4 2.4" />
      <path d="M5.6 11.4 8 13.8l2.4-2.4" />
    </Icon>
  );
}

/** New file: a page with a plus where its corner fold would be. */
export function NewFileIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.2 1.9H4.3a1 1 0 0 0-1 1v10.2a1 1 0 0 0 1 1h4.1" />
      <path d="M9.2 1.9 12.7 5.4v2" />
      <path d="M12 9.4v4.2" />
      <path d="M9.9 11.5h4.2" />
    </Icon>
  );
}

/** New folder: the tree's own folder shape with a plus inside it. */
export function NewFolderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14.3 8.4V4.6a.9.9 0 0 0-.9-.9H7.3L5.8 1.9H2.6a.9.9 0 0 0-.9.9v9a.9.9 0 0 0 .9.9h5.3" />
      <path d="M11.8 9.4v4.2" />
      <path d="M9.7 11.5h4.2" />
    </Icon>
  );
}

/** Toolbar overflow: the actions a narrow pane header cannot show as buttons. */
export function OverflowIcon(props: IconProps) {
  return (
    <Icon {...props} strokeWidth={2}>
      <path d="M8 3.6h.01M8 8h.01M8 12.4h.01" />
    </Icon>
  );
}

/** An eye over the page: the file rendered instead of as source. */
export function PreviewIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M1.6 8S4 3.9 8 3.9 14.4 8 14.4 8 12 12.1 8 12.1 1.6 8 1.6 8Z" />
      <circle cx="8" cy="8" r="1.9" />
    </Icon>
  );
}

/** A name beside its lines: who last touched each of them. */
export function BlameIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="4.2" cy="4.6" r="1.9" />
      <path d="M1.4 12.4c0-2 1.2-3.4 2.8-3.4S7 10.4 7 12.4" />
      <path d="M9.4 4.4h5M9.4 8h5M9.4 11.6h5" />
    </Icon>
  );
}

/** Lines at their indents: the file reformatted. */
export function FormatIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.2 3.4h11.6M5.4 6.5h8.4M5.4 9.6h5.6M2.2 12.7h11.6" />
    </Icon>
  );
}

/** Pencil with a spark: the session named again by the model, not by hand. */
export function RetitleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.9 5.1l2.5 2.5-6 6-3.1.6.6-3.1z" />
      <path d="M12.6 1.4v3.2M11 3h3.2" />
    </Icon>
  );
}
