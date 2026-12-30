/**
 * Whether a click on a link is really the end of selecting its text.
 *
 * Only a selection that touches the link counts. One left elsewhere in the
 * window says nothing about this click: a press on ordinary text clears it
 * first, but WebKit keeps it when the press lands on an `<a href>`. Testing
 * for any selection at all left every URL dead after copying some text, until
 * a click somewhere else cleared it.
 */
export function selectionBlocks(
  selection: Pick<Selection, "isCollapsed" | "containsNode"> | null,
  link: Node,
): boolean {
  return selection !== null && !selection.isCollapsed && selection.containsNode(link, true);
}
