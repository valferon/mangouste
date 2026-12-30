/**
 * Editors that are not text fields, described so the rest of the app can treat
 * them as one.
 *
 * The Edit menu, the right-click menu and the X11 PRIMARY bridge were all
 * written against `<textarea>`: a `value`, a `selectionStart`, an
 * `execCommand`. The code editor is a `contenteditable` that keeps its own
 * document and draws only the lines on screen, so none of those answer for it.
 * `getSelection().toString()` over a long selection even answers *wrong*: it
 * holds the visible part.
 *
 * An editor registers one of these against its root element instead, and the
 * callers ask for it by event target. A registry rather than an import of the
 * editor, because the editor is loaded on demand and these callers are not.
 */

export interface RichField {
  readonly readOnly: boolean;
  focus(): void;
  /** The whole selection, off-screen lines included. "" when it is only a caret. */
  selection(): string;
  /** Replace the selection, as one undo step. */
  insert(text: string): void;
  /** Insert at a point on screen and leave the caret after it. Middle-click. */
  insertAt(x: number, y: number, text: string): void;
  deleteSelection(): void;
  selectAll(): void;
  undo(): void;
  redo(): void;
  /**
   * Remember the selection, and return what puts it back. A no-op once the
   * selection, the text or the focus has moved on.
   */
  remember(): () => void;
}

const fields = new WeakMap<Element, RichField>();
/** Marks a registered root, so a target can find its way up to it. */
const ATTRIBUTE = "data-rich-field";

/** Describe the editor rooted at `root`. Returns the way to take it back. */
export function registerRichField(root: HTMLElement, field: RichField): () => void {
  fields.set(root, field);
  root.setAttribute(ATTRIBUTE, "");
  return () => {
    fields.delete(root);
    root.removeAttribute(ATTRIBUTE);
  };
}

/** The editor `target` is inside of, if it is inside one. */
export function richFieldAt(target: EventTarget | null): RichField | null {
  // Not `instanceof Element`: there is no DOM where the tests of the callers run.
  const element = target as Partial<Element> | null;
  if (typeof element?.closest !== "function") return null;
  // A field inside the editor's own chrome (the find box) is a real input and
  // answers for itself.
  if (element.closest("input, textarea")) return null;
  const root = element.closest(`[${ATTRIBUTE}]`);
  return root ? fields.get(root) ?? null : null;
}
