/**
 * How much of a line is on screen, handed to the stylesheet.
 *
 * A block between two lines is as wide as the longest line in the file, which
 * puts whatever is at its right edge somewhere off to the right of the window.
 * CSS can pin the block to the view but cannot ask how wide the view is.
 */

import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

export const visibleWidth = ViewPlugin.fromClass(
  class {
    private width = 0;
    private readonly resized: ResizeObserver;

    constructor(view: EditorView) {
      this.measure(view);
      /*
       * CodeMirror watches the scroller's size, not the text's. A gutter that
       * fills in later (blame arriving, the line count reaching four digits)
       * narrows the text without touching the scroller, and wrapped lines then
       * break in new places while the gutters keep the old heights: every line
       * number below sits beside the wrong line until something else asks for
       * a measure.
       */
      this.resized = new ResizeObserver(() => {
        const width = view.contentDOM.clientWidth;
        if (width === this.width) return;
        this.width = width;
        view.requestMeasure();
      });
      this.resized.observe(view.contentDOM);
    }
    update(update: ViewUpdate) {
      if (update.geometryChanged) this.measure(update.view);
    }
    destroy() {
      this.resized.disconnect();
    }
    private measure(view: EditorView) {
      view.requestMeasure({
        key: this,
        read: ({ scrollDOM, contentDOM }) => ({
          gutters: contentDOM.offsetLeft,
          width: scrollDOM.clientWidth - contentDOM.offsetLeft,
        }),
        write: ({ gutters, width }) => {
          view.dom.style.setProperty("--editor-gutters", `${gutters}px`);
          view.dom.style.setProperty("--editor-visible", `${width}px`);
        },
      });
    }
  },
);
