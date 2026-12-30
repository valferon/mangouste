/**
 * Clickable URLs and file paths in a session's text.
 *
 * `linkify` finds the candidates, `pathKinds` says which paths exist, and this
 * renders them: a URL opens in the browser, a file opens in the viewer at the
 * line it names, a folder is revealed in the Explorer. A path that does not
 * exist stays plain text, so prose like `and/or` never turns into a dead link.
 *
 * Only inside a `LinkContext`. The chat pane provides one, because it knows
 * the folder its session runs in; anywhere else (a README preview) the text
 * renders as it always did.
 */

import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { selectionBlocks } from "../lib/linkClick";
import { linkify } from "../lib/linkify";
import { clipboardSet, openExternal, revealPath, statPaths } from "../lib/ipc";
import { useMenu } from "../lib/menu";
import type { MenuEntry } from "../lib/menuModel";
import { createPathKinds, type PathKind } from "../lib/pathKinds";
import { isMac } from "../lib/platform";

/** What a pane hands its links: how to read a path, and where to send a click. */
export interface LinkActions {
  /** The absolute path a candidate names, as written in this pane's text. */
  resolve: (raw: string) => string;
  openFile: (path: string, line: number | null, column: number | null) => void;
  revealDir: (path: string) => void;
}

export const LinkContext = createContext<LinkActions | null>(null);

/**
 * Most links one block of text renders. A `find` over a large tree is
 * thousands of paths, and each link is a component with a store subscription;
 * past this the rest of the block is one run of text.
 */
const MAX_LINKS = 400;

const pathKinds = createPathKinds(statPaths);

/**
 * Ask again about every path showing as plain text.
 *
 * For the end of a turn: Claude names a file in the turn that creates it, and
 * the mention was stat'ed before the file existed.
 */
export function refreshPathLinks() {
  pathKinds.forgetMisses();
}

const noSubscription = () => () => {};

/** What `path` is on disk, re-rendering only this caller when its answer lands. */
function usePathKind(path: string | null): PathKind | null | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (path === null ? noSubscription() : pathKinds.subscribe(path, listener)),
    [path],
  );
  const kind = useSyncExternalStore(
    subscribe,
    () => (path === null ? null : pathKinds.get(path)),
    () => null,
  );
  // Unknown, or a miss that may have gone stale: `request` skips what is fresh.
  useEffect(() => {
    if (path !== null && !kind) pathKinds.request([path]);
  }, [path, kind]);
  return kind;
}

const copyKey = isMac() ? "⌘" : "Ctrl";

function activates(event: KeyboardEvent): boolean {
  return event.key === "Enter" || event.key === " ";
}

/** A resolved, existing path and what can be done with it. */
export interface FileTarget {
  path: string;
  kind: PathKind;
  line: number | null;
  open: () => void;
  title: string;
  menu: MenuEntry[];
}

/**
 * The link behind a path candidate, or null while it is unknown or missing.
 *
 * Shared by `FileLink` and the markdown renderer's inline code, which draws
 * its own `<code>` but wants the same click, title and menu.
 */
export function useFileTarget(
  raw: string | null,
  line: number | null = null,
  column: number | null = null,
): FileTarget | null {
  const actions = useContext(LinkContext);
  const path = actions && raw ? actions.resolve(raw) : null;
  const kind = usePathKind(path);
  return useMemo(() => {
    if (!actions || path === null || !kind) return null;
    const at = kind === "file" && line !== null ? `:${line}` : "";
    const open =
      kind === "dir" ? () => actions.revealDir(path) : () => actions.openFile(path, line, column);
    const first =
      kind === "dir" ? "Reveal in Explorer" : line !== null ? `Open at Line ${line}` : "Open File";
    const menu: MenuEntry[] = [
      { label: first, run: open },
      { label: "Reveal in File Manager", run: () => void revealPath(path) },
      { label: "Copy Path", run: () => void clipboardSet(`${path}${at}`) },
      "separator",
      "editing",
    ];
    const verb = kind === "dir" ? "reveal" : "open";
    return { path, kind, line, open, title: `${path}${at} (click to ${verb}, ${copyKey}-click to copy)`, menu };
  }, [actions, path, kind, line, column]);
}

/**
 * Click to follow, modifier-click to copy, as markdown links already do.
 *
 * Not the second click of a double-click, nor the release of a drag that
 * selected text: both are someone selecting the path, not opening it.
 */
function follow(event: MouseEvent<HTMLElement>, copy: string, go: () => void) {
  event.preventDefault();
  event.stopPropagation();
  if (event.detail > 1 || selectionBlocks(window.getSelection(), event.currentTarget)) return;
  if (event.metaKey || event.ctrlKey || event.altKey) {
    void clipboardSet(copy);
    return;
  }
  go();
}

/** A path candidate: a link once it is known to exist, its text until then. */
export function FileLink({
  raw,
  line,
  column,
  children,
}: {
  raw: string;
  line: number | null;
  column: number | null;
  children: ReactNode;
}) {
  const menu = useMenu();
  const target = useFileTarget(raw, line, column);
  if (!target) return <>{children}</>;
  return (
    <span
      className="file-link"
      data-kind={target.kind}
      role="link"
      tabIndex={0}
      title={target.title}
      onClick={(event) => follow(event, target.path, target.open)}
      onKeyDown={(event) => {
        if (!activates(event)) return;
        event.preventDefault();
        target.open();
      }}
      onContextMenu={(event) => menu.openContextMenu(event, target.menu)}
    >
      {children}
    </span>
  );
}

/** Open a URL in the browser, or copy it when the OS will not take it. */
export function openUrl(href: string) {
  void openExternal(href).then((opened) => {
    if (!opened) void clipboardSet(href);
  });
}

export function UrlLink({ href, children }: { href: string; children: ReactNode }) {
  const menu = useMenu();
  return (
    <a
      className="url-link"
      href={href}
      title={`${href} (click to open, ${copyKey}-click to copy)`}
      onClick={(event) => follow(event, href, () => openUrl(href))}
      onContextMenu={(event) =>
        menu.openContextMenu(event, [
          { label: "Open Link", run: () => openUrl(href) },
          { label: "Copy Link", run: () => void clipboardSet(href) },
          "separator",
          "editing",
        ])
      }
    >
      {children}
    </a>
  );
}

/**
 * Plain text with its URLs and existing paths made clickable.
 *
 * Renders the text untouched outside a `LinkContext`, so a component can use
 * it unconditionally.
 */
export const LinkedText = memo(function LinkedText({ text }: { text: string }) {
  const linked = useContext(LinkContext) !== null;
  const segments = useMemo(() => (linked ? linkify(text) : null), [linked, text]);
  if (segments === null) return <>{text}</>;
  const nodes: ReactNode[] = [];
  let links = 0;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment.kind === "text") {
      nodes.push(<Fragment key={index}>{segment.text}</Fragment>);
      continue;
    }
    if (links === MAX_LINKS) {
      const rest = segments.slice(index).map((each) => each.text).join("");
      nodes.push(<Fragment key={index}>{rest}</Fragment>);
      break;
    }
    links += 1;
    nodes.push(
      segment.kind === "url" ? (
        <UrlLink key={index} href={segment.href}>
          {segment.text}
        </UrlLink>
      ) : (
        <FileLink key={index} raw={segment.path} line={segment.line} column={segment.column}>
          {segment.text}
        </FileLink>
      ),
    );
  }
  return <>{nodes}</>;
});
