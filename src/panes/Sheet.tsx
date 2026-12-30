/**
 * A dialog over the window: the scrim, the title, the way out.
 *
 * Every dialog had its own copy of this, and they had drifted: some closed on
 * Escape and some did not, some had a close button and some did not.
 */

import { useEffect, useRef, type ReactNode, type Ref } from "react";
import { ClearIcon } from "../lib/icons";
import { useDialogFocus } from "../lib/useDialogFocus";

/**
 * What Escape means something to before it means "close": a menu open over the
 * dialog, and a field that cancels its own edit with it. Such a field says so
 * with `data-owns-escape`, because this listens ahead of every handler inside.
 */
function escapeIsTaken(event: KeyboardEvent): boolean {
  if (document.querySelector(".menu-panel")) return true;
  return event.target instanceof Element && event.target.closest("[data-owns-escape]") !== null;
}

interface SheetProps {
  title: string;
  onClose: () => void;
  /** Picks the width and any layout of its own, from `styles/sheet.css`. */
  className?: string;
  /** The buttons that answer it, right-aligned under a rule. */
  actions?: ReactNode;
  scrimRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export function Sheet({ title, onClose, className = "", actions, scrimRef, children }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel);
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => {
    // Capture, and stopped: Escape also interrupts a running turn, and closing
    // a dialog over a chat must not cost the turn behind it.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || escapeIsTaken(event)) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <div
      className="quickopen-scrim"
      ref={scrimRef}
      onMouseDown={(event) => event.button === 0 && onClose()}
    >
      <div
        className={`sheet ${className}`}
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <span className="sheet-title">{title}</span>
          <button type="button" className="sheet-close" title="Close (Escape)" aria-label="Close" onClick={onClose}>
            <ClearIcon />
          </button>
        </div>
        {children}
        {actions && <div className="sheet-actions">{actions}</div>}
      </div>
    </div>
  );
}
