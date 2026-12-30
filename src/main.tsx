import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { shareGlyphClock } from "./lib/glyphClock";
import { initStore } from "./lib/persist";
import "@xterm/xterm/css/xterm.css";
import "./themes.css";
import "./styles/tokens.css";
import "./styles.css";
import "./styles/controls.css";
import "./styles/chrome.css";
import "./styles/explorer.css";
import "./styles/sheet.css";
import "./styles/composer.css";
import "./styles/editor.css";
import "./styles/palette.css";
import "./styles/prompts.css";

// Before the first render, because every pane reads its stored state in a
// `useState` initialiser and a migration has to have happened by then.
initStore();

// Before the first render too, so the first glyph is on the clock as well.
shareGlyphClock(document);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
