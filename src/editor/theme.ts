/**
 * The editor's look, all of it out of the app's own tokens.
 *
 * Nothing here names a colour. The palettes in `themes.css` are read from VS
 * Code's theme files and the same `--syn-*` roles paint the chat's code blocks
 * and the diffs, so a file reads the same in all three, and switching theme
 * repaints an open editor without it being told.
 */

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const highlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-comment)" },
  {
    tag: [t.keyword, t.modifier, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.self],
    color: "var(--syn-keyword)",
  },
  { tag: t.controlKeyword, color: "var(--syn-control)" },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue], color: "var(--syn-string)" },
  { tag: [t.regexp, t.escape], color: "var(--syn-regexp)" },
  { tag: [t.number, t.integer, t.float], color: "var(--syn-number)" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName],
    color: "var(--syn-function)",
  },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: "var(--syn-type)" },
  {
    tag: [t.variableName, t.propertyName, t.definition(t.variableName), t.definition(t.propertyName), t.attributeName, t.labelName],
    color: "var(--syn-variable)",
  },
  { tag: [t.bool, t.null, t.atom, t.constant(t.variableName), t.standard(t.variableName)], color: "var(--syn-constant)" },
  { tag: [t.tagName, t.angleBracket], color: "var(--syn-tag)" },
  { tag: [t.meta, t.processingInstruction, t.annotation], color: "var(--syn-control)" },
  { tag: t.heading, color: "var(--syn-keyword)", fontWeight: "600" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--syn-string)", textDecoration: "underline" },
  { tag: t.quote, color: "var(--syn-comment)" },
  { tag: t.monospace, color: "var(--syn-string)" },
  { tag: t.inserted, color: "var(--green)" },
  { tag: t.deleted, color: "var(--red)" },
  { tag: t.invalid, color: "var(--red)" },
]);

/**
 * Geometry and surfaces. Written against CodeMirror's own class names, so it
 * lives beside the code that depends on them rather than in the stylesheet,
 * which has everything this app draws itself (`styles/editor.css`).
 */
const surface = EditorView.theme({
  "&": {
    flex: "1",
    minWidth: "0",
    minHeight: "0",
    height: "100%",
    color: "var(--fg)",
    backgroundColor: "var(--bg)",
    fontSize: "var(--editor-font-size)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "var(--editor-line-height)",
    overflow: "auto",
  },
  ".cm-content": { padding: "6px 0", caretColor: "var(--fg-bright)" },
  ".cm-line": { padding: "0 12px 0 4px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg-bright)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": {
    background: "var(--editor-selection)",
  },
  "&:not(.cm-focused) > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    background: "var(--editor-selection-blur)",
  },
  ".cm-activeLine": { backgroundColor: "var(--editor-active-line)" },
  ".cm-gutters": {
    backgroundColor: "var(--bg)",
    color: "var(--editor-line-number)",
    border: "none",
    paddingRight: "4px",
  },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "4ch", padding: "0 6px 0 8px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg)" },
  ".cm-foldGutter .cm-gutterElement": { width: "14px", padding: "0", cursor: "pointer" },
  ".cm-foldPlaceholder": {
    margin: "0 4px",
    padding: "0 6px",
    border: "none",
    borderRadius: "var(--radius-sm)",
    background: "var(--accent-tint)",
    color: "var(--fg-dim)",
  },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    background: "transparent",
    outline: "1px solid var(--editor-bracket)",
  },
  ".cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket": {
    background: "transparent",
    color: "var(--red)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--editor-match-word)" },
  ".cm-searchMatch": {
    backgroundColor: "var(--editor-find)",
    borderRadius: "2px",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--editor-find-current)",
    outline: "1px solid var(--accent)",
  },
  ".cm-panels": { backgroundColor: "transparent", color: "var(--fg)", border: "none", zIndex: "12" },
  ".cm-panels.cm-panels-top": { borderBottom: "none" },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    backgroundColor: "var(--surface-raised)",
    boxShadow: "var(--shadow-menu)",
    overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--font-mono)",
    fontSize: "var(--text-sm)",
    maxHeight: "16em",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 10px 2px 4px", lineHeight: "1.6" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    background: "var(--accent)",
    color: "var(--accent-fg)",
  },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-completionDetail": { color: "inherit", opacity: "0.65", fontStyle: "normal" },
});

export const editorTheme = [surface, syntaxHighlighting(highlight)];
