import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { previewFor } from "../lib/binary";
import { highlightCode } from "../lib/highlight";
import { clipboardSet, readFileBytes } from "../lib/ipc";
import { selectionBlocks } from "../lib/linkClick";
import { parsePathRef } from "../lib/linkify";
import { isPathLike, resolvePath } from "../lib/paths";
import { isMac } from "../lib/platform";
import { useMenu } from "../lib/menu";
import { remarkFileRefs } from "../lib/remarkFileRefs";
import { FileLink, LinkContext, openUrl, useFileTarget } from "./LinkedText";

interface MarkdownProps {
  children: string;
  /** Called when a fenced path or inline code that looks like a path is clicked. */
  onOpenFile?: (path: string) => void;
  /**
   * The folder a markdown file lives in, when this is a preview of one.
   *
   * Relative links then open as files beside it, and relative images are read
   * from disk, as GitHub renders a README. Unset for Claude's prose, whose
   * links are the web's.
   */
  baseDir?: string;
}

/** A link or image source with a scheme of its own, or a bare `#anchor`. */
const NOT_A_FILE = /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i;

/** `%20` back to a space; a malformed escape is left as written rather than thrown. */
function decodePath(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

/** Largest image a preview reads off disk, so a stray video link cannot stall it. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * An image beside the markdown file, read through the backend.
 *
 * The webview cannot load `file://`, and a relative `src` resolves against the
 * app's own origin, so the bytes come over IPC and go in as a data URL.
 */
function LocalImage({ path, alt }: { path: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    setFailed(false);
    const preview = previewFor(path);
    if (preview.kind !== "image") {
      setFailed(true);
      return;
    }
    void readFileBytes(path, MAX_IMAGE_BYTES)
      .then((file) => {
        if (cancelled) return;
        if (file.truncated) setFailed(true);
        else setSrc(`data:${preview.mime};base64,${file.data}`);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [path]);
  if (failed) return <span className="markdown-missing-image" title={path}>[{alt || path}]</span>;
  return src ? <img src={src} alt={alt} title={path} /> : null;
}

function CodeBlock({ language, code }: { language: string | null; code: string }) {
  const menu = useMenu();
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef(0);

  // The reset must not fire into an unmounted component.
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  const copy = useCallback(async () => {
    try {
      await clipboardSet(code);
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard unavailable; the code is still selectable by hand.
    }
  }, [code]);

  // Re-tokenising is the expensive part of rendering a streaming message, and
  // the deltas that do not touch this block must not pay for it.
  const tokens = useMemo(() => highlightCode(code, language), [code, language]);

  return (
    <div
      className="code-block"
      onContextMenu={(event) =>
        menu.openContextMenu(event, [
          { label: "Copy Code Block", run: () => void copy() },
          "separator",
          "editing",
        ])
      }
    >
      <div className="code-head">
        <span className="code-lang">{language ?? "text"}</span>
        <button onClick={() => void copy()} title="Copy">
          {copied ? "copied" : "copy"}
        </button>
      </div>
      <pre>
        <code className="hljs">{tokens}</code>
      </pre>
    </div>
  );
}

/**
 * Inline code, a link when it names a file.
 *
 * In a chat (inside a `LinkContext`) the span is read whole as a path with an
 * optional `:line`, and becomes a link only once the path is known to exist:
 * `README.md` opens, `useState` and a commit hash stay code. In a preview the
 * old rule holds, since a README's own links are its business.
 */
function InlineCode({
  text,
  onOpenFile,
  props,
}: {
  text: string;
  onOpenFile?: (path: string) => void;
  props: Record<string, unknown>;
}) {
  const menu = useMenu();
  const linked = useContext(LinkContext) !== null;
  const ref = useMemo(() => (linked ? parsePathRef(text) : null), [linked, text]);
  const target = useFileTarget(ref?.path ?? null, ref?.line ?? null, ref?.column ?? null);
  const legacyPath = !linked && isPathLike(text) && onOpenFile ? text.replace(/:\d+$/, "") : null;
  const open = target ? target.open : legacyPath !== null ? () => onOpenFile?.(legacyPath) : null;
  return (
    <code
      {...props}
      className={open ? "inline-code path" : "inline-code"}
      title={target?.title}
      onClick={
        open
          ? (event) => {
              // A double-click or a drag-select is someone selecting the text.
              if (event.detail > 1 || selectionBlocks(window.getSelection(), event.currentTarget)) return;
              if (target && (event.metaKey || event.ctrlKey || event.altKey)) {
                void clipboardSet(target.path);
                return;
              }
              open();
            }
          : undefined
      }
      onContextMenu={(event) =>
        menu.openContextMenu(
          event,
          target
            ? [
                ...target.menu.filter((entry) => entry !== "editing" && entry !== "separator"),
                { label: "Copy", run: () => void clipboardSet(text) },
                "separator",
                "editing",
              ]
            : [
                legacyPath !== null && { label: "Open File", run: () => onOpenFile?.(legacyPath) },
                { label: "Copy", run: () => void clipboardSet(text) },
                "separator",
                "editing",
              ],
        )
      }
    >
      {text}
    </code>
  );
}

/** A path in prose, marked by `remarkFileRefs`. */
function FileRefElement({ children, ...props }: Record<string, unknown>) {
  const attr = (name: string) => (typeof props[name] === "string" ? (props[name] as string) : "");
  const number = (name: string) => (attr(name) ? Number(attr(name)) : null);
  return (
    <FileLink raw={attr("data-path")} line={number("data-line")} column={number("data-column")}>
      {children as ReactNode}
    </FileLink>
  );
}

/** Plugins for Claude's prose, which also links the paths it names. */
const CHAT_PLUGINS = [remarkGfm, remarkFileRefs];
const PREVIEW_PLUGINS = [remarkGfm];

/**
 * Assistant text rendered as GitHub-flavoured markdown, matching what the
 * Claude Code VSCode extension does (it bundles react-markdown + remark-gfm).
 *
 * Raw HTML is deliberately NOT enabled: model output is untrusted input, and
 * `rehype-raw` would let it inject markup into the app's own DOM.
 */
export const Markdown = memo(function Markdown({ children, onOpenFile, baseDir }: MarkdownProps) {
  const linked = useContext(LinkContext) !== null;
  // Stable across renders: react-markdown uses these as component types, so a
  // fresh object per streaming delta remounted every code block and link in
  // the message, throwing away their highlighting and their path lookups.
  const components = useMemo(() => {
    const base: Components = {
      code({ className, children: content, ...props }) {
        const raw = String(content);
        const text = raw.replace(/\n$/, "");
        const fenced = /language-(\w+)/.exec(className ?? "");
        // react-markdown v10 gives fenced blocks a language class and always
        // ends their text with a newline; inline code never has one. The
        // check runs on the raw text: after the strip, a one-line fence with
        // no language looked inline and became a chip inside a bare `<pre>`,
        // which never wraps.
        if (!fenced && !raw.includes("\n")) {
          return <InlineCode text={text} onOpenFile={onOpenFile} props={props} />;
        }
        return <CodeBlock language={fenced?.[1] ?? null} code={text} />;
      },
      // Following a link in place would navigate the whole webview away
      // from the app, so it goes to the desktop browser instead. Modifier
      // clicks copy, which is all a link could do before.
      a({ href, children: content }) {
        // In a preview, `docs/setup.md` is the file beside this one.
        if (baseDir !== undefined && onOpenFile && href && !NOT_A_FILE.test(href)) {
          const target = resolvePath(baseDir, decodePath(href.replace(/[?#].*$/, "")));
          return (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault();
                onOpenFile(target);
              }}
              title={target}
            >
              {content}
            </a>
          );
        }
        return (
          <a
            href={href}
            onClick={(event) => {
              event.preventDefault();
              if (!href) return;
              if (event.metaKey || event.ctrlKey || event.altKey) {
                void clipboardSet(href);
                return;
              }
              // A scheme the OS will not take (or a bare `#anchor`) is
              // still worth copying rather than swallowing the click.
              openUrl(href);
            }}
            title={`${href}\nClick to open, ${
              isMac() ? "⌘" : "Ctrl"
            }-click to copy`}
          >
            {content}
          </a>
        );
      },
      img({ src, alt }) {
        if (baseDir !== undefined && typeof src === "string" && src && !NOT_A_FILE.test(src)) {
          return <LocalImage path={resolvePath(baseDir, decodePath(src))} alt={alt ?? ""} />;
        }
        return <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} />;
      },
    };
    return { ...base, "file-ref": FileRefElement } as Components;
  }, [onOpenFile, baseDir]);
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={linked && baseDir === undefined ? CHAT_PLUGINS : PREVIEW_PLUGINS}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
});
