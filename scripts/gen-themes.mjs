/**
 * Generate `src/themes.css` from VS Code's own bundled colour themes.
 *
 * The palettes are not transcribed by hand: they are read out of the theme JSON
 * that ships inside a VS Code install, so "Monokai" here is the Monokai people
 * already know rather than an approximation of it. Run this again to add a theme
 * or to pick up upstream retunes:
 *
 *   npm run gen:themes -- [path-to-vscode-resources/app/extensions]
 *
 * A theme JSON gives far less than it looks like it does. VS Code fills most of
 * the workbench in code, so a sparse theme such as Dark+ names 36 colours and
 * inherits a few hundred. Everything this app needs and a theme does not name is
 * therefore derived from what it does name — see `pick` and the mixes below —
 * rather than left to a fallback that would make half the themes look identical.
 *
 * Themes VS Code does not bundle — Monokai++, One Monokai — are vendored under
 * `vendor/themes/`, with their licences, exactly as their extensions publish
 * them, and read from there. A `.tmTheme` is handled the way VS Code handles
 * one: the scope-less first rule's `background`, `foreground` and `selection`
 * become editor colours, and the rest are TextMate rules like any other.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOTS = [
  process.argv[2],
  "/usr/share/code/resources/app/extensions",
  "/usr/share/codium/resources/app/extensions",
  "/usr/share/code-insiders/resources/app/extensions",
  "/snap/code/current/usr/share/code/resources/app/extensions",
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions",
].filter(Boolean);

const root = ROOTS.find((path) => existsSync(join(path, "theme-defaults")));
if (!root) {
  console.error(
    `No VS Code install found. Looked in:\n  ${ROOTS.join("\n  ")}\n` +
      `Pass the extensions directory as an argument.`,
  );
  process.exit(1);
}

/**
 * id, label, kind, and where the palette comes from. Order is menu order.
 *
 * `file` is under the VS Code install unless it starts with `vendor/` or
 * `themes/`, which are this repo: a marketplace theme kept verbatim, and a
 * palette of our own with no licensed original to vendor. A vendored `uiTheme: vs-dark` extension paints over VS Code's dark
 * workbench defaults, so `base` names the bundled theme that fills in whatever
 * colours it does not set — the fallback VS Code itself applies. Token rules
 * are never inherited from the base: VS Code adds none, and neither does this.
 */
const DARK_BASE = "theme-defaults/themes/dark_plus.json";
const THEMES = [
  { id: "dark-plus", label: "Dark+", kind: "dark", file: "theme-defaults/themes/dark_plus.json" },
  { id: "dark-modern", label: "Dark Modern", kind: "dark", file: "theme-defaults/themes/dark_modern.json" },
  { id: "monokai", label: "Monokai", kind: "dark", file: "theme-monokai/themes/monokai-color-theme.json" },
  { id: "monokai-dimmed", label: "Monokai Dimmed", kind: "dark", file: "theme-monokai-dimmed/themes/dimmed-monokai-color-theme.json" },
  { id: "monokai-plusplus", label: "Monokai++", kind: "dark", file: "vendor/themes/monokai-plusplus/Monokai++-color-theme.json", base: DARK_BASE },
  { id: "monokai-plusplus-unified", label: "Monokai++ Unified", kind: "dark", file: "vendor/themes/monokai-plusplus/Monokai++-Unified-color-theme.json", base: DARK_BASE },
  { id: "one-monokai", label: "One Monokai", kind: "dark", file: "vendor/themes/one-monokai/OneMonokai-color-theme.json", base: DARK_BASE },
  { id: "solarized-dark", label: "Solarized Dark", kind: "dark", file: "theme-solarized-dark/themes/solarized-dark-color-theme.json" },
  { id: "abyss", label: "Abyss", kind: "dark", file: "theme-abyss/themes/abyss-color-theme.json" },
  { id: "kimbie-dark", label: "Kimbie Dark", kind: "dark", file: "theme-kimbie-dark/themes/kimbie-dark-color-theme.json" },
  { id: "red", label: "Red", kind: "dark", file: "theme-red/themes/Red-color-theme.json" },
  { id: "tomorrow-night-blue", label: "Tomorrow Night Blue", kind: "dark", file: "theme-tomorrow-night-blue/themes/tomorrow-night-blue-color-theme.json" },
  { id: "hc-black", label: "High Contrast Dark", kind: "dark", file: "theme-defaults/themes/hc_black.json" },
  { id: "light-plus", label: "Light+", kind: "light", file: "theme-defaults/themes/light_plus.json" },
  { id: "light-modern", label: "Light Modern", kind: "light", file: "theme-defaults/themes/light_modern.json" },
  { id: "solarized-light", label: "Solarized Light", kind: "light", file: "theme-solarized-light/themes/solarized-light-color-theme.json" },
  { id: "quiet-light", label: "Quiet Light", kind: "light", file: "theme-quietlight/themes/quietlight-color-theme.json" },
  { id: "monokai-sun", label: "Monokai Sun", kind: "light", file: "themes/monokai-sun/monokai-sun-color-theme.json" },
  { id: "light-modern-warm", label: "Light Modern Warm", kind: "light", file: "themes/light-modern-warm/light-modern-warm-color-theme.json" },
  { id: "hc-light", label: "High Contrast Light", kind: "light", file: "theme-defaults/themes/hc_light.json" },
];

/** Resolve a THEMES `file`: the repo for vendored and first-party themes, the
    install for the rest. */
const IN_REPO = ["vendor/", "themes/"];
const locate = (file) =>
  IN_REPO.some((prefix) => file.startsWith(prefix)) ? resolve(file) : join(root, file);

/* ---------- colour arithmetic ---------- */

function parse(hex) {
  const raw = hex.replace("#", "");
  const full =
    raw.length <= 4
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
    a: full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1,
  };
}

const hex = ({ r, g, b }) =>
  "#" + [r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");

/** Flatten any alpha onto `over`, so every token this emits is opaque. */
function flatten(color, over) {
  const c = parse(color);
  if (c.a === 1) return hex(c);
  const b = parse(over);
  return hex({
    r: c.r * c.a + b.r * (1 - c.a),
    g: c.g * c.a + b.g * (1 - c.a),
    b: c.b * c.a + b.b * (1 - c.a),
  });
}

function mix(from, to, t) {
  const a = parse(from);
  const b = parse(to);
  return hex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
}

function luminance(color) {
  const { r, g, b } = parse(color);
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Push a colour away from the surface until it is readable on it.
 *
 * Only ever applied to values this script derived rather than read: a colour the
 * theme names is the theme's own decision and is left exactly as written.
 */
function readable(color, bg, kind, target) {
  if (contrast(color, bg) >= target) return color;
  const anchor = kind === "light" ? "#000000" : "#ffffff";
  for (let t = 0.05; t <= 0.8; t += 0.05) {
    const candidate = mix(color, anchor, t);
    if (contrast(candidate, bg) >= target) return candidate;
  }
  return mix(color, anchor, 0.8);
}

const alpha = (color, a) => color + Math.round(a * 255).toString(16).padStart(2, "0");

/* ---------- theme loading ---------- */

function load(path, base) {
  const theme = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  let colors = {};
  let tokens = [];
  if (theme.include) {
    const parent = load(resolve(dirname(path), theme.include));
    colors = { ...parent.colors };
    tokens = [...parent.tokens];
  } else if (base) {
    colors = { ...load(base).colors };
  }
  colors = { ...colors, ...(theme.colors ?? {}) };
  if (typeof theme.tokenColors === "string") {
    const tm = loadTmTheme(resolve(dirname(path), theme.tokenColors));
    // VS Code applies the plist's editor colours after the theme's own
    // `colors`, so they win here too.
    colors = { ...colors, ...tm.colors };
    tokens = [...tokens, ...tm.tokens];
  } else {
    tokens = [...tokens, ...(theme.tokenColors ?? [])];
  }
  return { colors, tokens };
}

/** What VS Code lifts out of a `.tmTheme`'s scope-less global rule. */
const TM_GLOBALS = {
  background: "editor.background",
  foreground: "editor.foreground",
  selection: "editor.selectionBackground",
  inactiveSelection: "editor.inactiveSelectionBackground",
  lineHighlight: "editor.lineHighlightBackground",
  caret: "editorCursor.foreground",
  invisibles: "editorWhitespace.foreground",
};

/**
 * Read a `.tmTheme`.
 *
 * A plist of `<dict>`, `<array>` and `<string>` nodes, which is all a colour
 * theme ever uses of the format — so this is a reader for exactly that, not a
 * plist library. Returns the TextMate rules, in the shape a JSON theme's
 * `tokenColors` has, plus the editor colours from the global rule.
 */
function loadTmTheme(path) {
  const xml = readFileSync(path, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const tags = [...xml.matchAll(/<(\/?)(dict|array|key|string|true|false|integer|real|date|data)\b[^>]*?(\/?)>([^<]*)/g)];
  const text = (raw) =>
    raw
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .trim();
  let i = 0;
  const closes = (name) => tags[i][1] === "/" && tags[i][2] === name;
  function value() {
    const [, close, name, self, body] = tags[i++];
    if (close) throw new Error(`${path}: unexpected </${name}>`);
    if (name === "dict") {
      const out = {};
      while (!closes("dict")) {
        const key = tags[i++];
        if (key[2] !== "key") throw new Error(`${path}: expected <key>, got <${key[2]}>`);
        i += 1; // </key>
        out[text(key[4])] = value();
      }
      i += 1; // </dict>
      return out;
    }
    if (name === "array") {
      const out = [];
      while (!closes("array")) out.push(value());
      i += 1; // </array>
      return out;
    }
    if (!self) i += 1; // the closing tag of a scalar
    if (name === "true") return true;
    if (name === "false") return false;
    if (name === "integer" || name === "real") return Number(body);
    return text(body);
  }
  const rules = value().settings ?? [];
  const colors = {};
  for (const rule of rules) {
    if (rule.scope || !rule.settings) continue;
    for (const [key, id] of Object.entries(TM_GLOBALS)) {
      if (typeof rule.settings[key] === "string") colors[id] = rule.settings[key];
    }
  }
  return { colors, tokens: rules };
}

/**
 * Resolve a TextMate scope to a foreground.
 *
 * Rule scopes match by prefix — a rule for `string` colours
 * `string.quoted.double` — so the longest matching rule wins, and rules whose
 * scope is a descendant selector (`source.go entity.name`) are skipped because
 * they only apply inside a language this has no notion of.
 */
function scopeColor(tokens, query) {
  let best = null;
  let bestLength = -1;
  for (const rule of tokens) {
    const fg = rule.settings?.foreground;
    if (!fg) continue;
    const scopes = Array.isArray(rule.scope) ? rule.scope : String(rule.scope ?? "").split(",");
    for (const raw of scopes) {
      const scope = raw.trim();
      if (!scope || scope.includes(" ")) continue;
      if (query !== scope && !query.startsWith(scope + ".")) continue;
      if (scope.length > bestLength) {
        bestLength = scope.length;
        best = fg;
      }
    }
  }
  return best;
}

/** First scope in the list that the theme actually colours. */
function syntax(tokens, queries) {
  for (const query of queries) {
    const found = scopeColor(tokens, query);
    if (found) return found;
  }
  return null;
}

const SYNTAX_ROLES = {
  "--syn-comment": ["comment"],
  "--syn-keyword": ["storage.type", "storage", "keyword"],
  "--syn-control": ["keyword.control", "keyword"],
  "--syn-string": ["string.quoted", "string"],
  "--syn-number": ["constant.numeric", "constant"],
  "--syn-function": ["entity.name.function", "support.function"],
  "--syn-type": ["entity.name.type", "support.type", "support.class", "entity.name.class"],
  "--syn-variable": ["variable.other", "variable"],
  "--syn-constant": ["constant.language", "support.constant", "constant"],
  "--syn-tag": ["entity.name.tag", "meta.tag"],
  "--syn-regexp": ["string.regexp", "constant.character.escape"],
};

/**
 * Least contrast `--fg-bright` may have against `--bg-active`. WCAG's floor for
 * large text is 3:1; this sits under it because Monokai++ Unified's blue
 * selection under its near-white text is 2.7:1 and that is the theme's look,
 * the same one VS Code shows. Anything lower is unreadable, not a look.
 */
const ACTIVE_FLOOR = 2.5;

/**
 * Least contrast `--fg-dim` may have against a surface that can host it, and
 * how much room a surface needs before it counts as one.
 *
 * 4.5:1 is WCAG AA for text this size. The gate is there because `--bg-elevated`
 * is whatever the theme calls a widget background, and some of those are mid
 * greys — Monokai Dimmed's is #525252, where the theme's own plain text manages
 * 4.6:1. Asking quiet text to clear 4.5:1 on that surface makes it brighter
 * than the text it is meant to be quieter than, which is a worse lie than a
 * faint label on one sheet. So the floor applies where plain text has room to
 * spare, and the surface's own contrast is the answer everywhere else.
 */
const DIM_FLOOR = 4.5;
const DIM_HOST = 6.0;

/** VS Code's own ANSI ramp, for the themes that do not name one. */
const ANSI = {
  dark: {
    black: "#000000", red: "#cd3131", green: "#0dbc79", yellow: "#e5e510",
    blue: "#2472c8", magenta: "#bc3fbc", cyan: "#11a8cd", white: "#e5e5e5",
    brightBlack: "#666666", brightRed: "#f14c4c", brightGreen: "#23d18b",
    brightYellow: "#f5f543", brightBlue: "#3b8eea", brightMagenta: "#d670d6",
    brightCyan: "#29b8db", brightWhite: "#e5e5e5",
  },
  light: {
    black: "#000000", red: "#cd3131", green: "#00bc00", yellow: "#949800",
    blue: "#0451a5", magenta: "#bc05bc", cyan: "#0598bc", white: "#555555",
    brightBlack: "#666666", brightRed: "#cd3131", brightGreen: "#14ce14",
    brightYellow: "#b5ba00", brightBlue: "#0451a5", brightMagenta: "#bc05bc",
    brightCyan: "#0598bc", brightWhite: "#a5a5a5",
  },
};

/**
 * What VS Code paints a side bar with when the theme does not say.
 *
 * Its own registry defaults, not a mix: Light+ and Dark+ both leave
 * `sideBar.background` out and rely on these. Deriving it instead put Light+'s
 * side bar on the editor's own white, and a window whose every surface is one
 * colour has nothing but hairlines to say where a pane ends.
 */
const SIDE_BAR = { dark: "#252526", light: "#f3f3f3" };

/** VS Code's own `editorWarning.foreground`, for a theme that names no warning. */
const WARNING = { dark: "#cca700", light: "#bf8803" };

/** High contrast separates surfaces with borders, and VS Code keeps them flat. */
const HIGH_CONTRAST = new Set(["hc-black", "hc-light"]);

function build({ id, label, kind, file, base }) {
  const { colors, tokens } = load(locate(file), base ? join(root, base) : undefined);
  const pick = (...keys) => {
    for (const key of keys) {
      if (typeof key !== "string") return key;
      if (colors[key]) return colors[key];
    }
    return null;
  };

  const bg = flatten(pick("editor.background") ?? (kind === "dark" ? "#1e1e1e" : "#ffffff"), "#808080");
  const fg = flatten(pick("editor.foreground", "foreground") ?? (kind === "dark" ? "#cccccc" : "#3b3b3b"), bg);
  const toward = kind === "dark" ? "#ffffff" : "#000000";
  const away = kind === "dark" ? "#000000" : "#ffffff";

  const panel = flatten(pick("sideBar.background", "editorGroupHeader.tabsBackground") ?? (HIGH_CONTRAST.has(id) ? bg : SIDE_BAR[kind]), bg);
  const elevated = flatten(pick("editorWidget.background", "dropdown.background", "menu.background") ?? mix(bg, away, 0.3), bg);
  const hover = flatten(pick("list.hoverBackground") ?? mix(bg, toward, 0.08), bg);
  const bright = mix(fg, toward, 0.6);
  // The one surface besides `bg` that text is drawn on: the selected row, the
  // active tab, the pressed toggle. VS Code pairs `editor.selectionBackground`
  // with an `editor.selectionForeground` — black in High Contrast Dark, whose
  // selection is solid white — but this app has one foreground per theme and
  // draws `bright` here, so a candidate that would leave it unreadable is passed
  // over for the next. The only place a colour the theme names is not taken as
  // written: white on white is not a decision anyone made.
  const active =
    [
      pick("list.activeSelectionBackground"),
      pick("editor.selectionBackground"),
      pick("list.inactiveSelectionBackground"),
      mix(bg, toward, 0.2),
    ]
      .filter(Boolean)
      .map((color) => flatten(color, bg))
      .find((color) => contrast(bright, color) >= ACTIVE_FLOOR) ?? mix(bg, toward, 0.3);
  const border = flatten(pick("panel.border", "editorGroup.border", "sideBar.border", "contrastBorder") ?? mix(bg, toward, 0.16), bg);
  // Dim text has to be dimmer than plain text and still readable. Light Modern
  // sets `descriptionForeground` to exactly its `editor.foreground`, which is
  // faithful and useless here, so a candidate that is not actually quieter than
  // `fg` is passed over rather than accepted for having the right name.
  const plain = contrast(fg, bg);
  // `bg` is not the only surface this is written on: the rail draws it on
  // `panel` and every sheet, dropdown and menu draws it on `elevated`. That
  // half-step of grey is what this used to ignore — Light Modern's
  // `descriptionForeground` clears the floor on the white editor background and
  // lands at 4.3:1 on the #f8f8f8 sheet in front of it, which is where the
  // update sheet writes its date and its own buttons. A candidate is pushed
  // clear of each hosting surface in turn; every surface in a theme sits on the
  // same side of its text, so satisfying the next cannot undo the last.
  const hosts = [panel, elevated].filter((surface) => contrast(fg, surface) >= DIM_HOST);
  const legible = (color) =>
    hosts.reduce(
      (soFar, surface) => readable(soFar, surface, kind, DIM_FLOOR),
      readable(color, bg, kind, 4.0),
    );
  const dims = [
    pick("descriptionForeground"),
    pick("editorLineNumber.foreground"),
    mix(fg, bg, 0.35),
  ]
    .filter(Boolean)
    .map((color) => flatten(color, bg))
    .map(legible);
  const dim = dims.find((color) => contrast(color, bg) < plain * 0.92) ?? dims.at(-1);
  const accent = flatten(pick("button.background", "focusBorder", "textLink.foreground", "progressBar.background") ?? "#0078d4", bg);
  const accentFg = flatten(pick("button.foreground") ?? (luminance(accent) > 0.4 ? "#000000" : "#ffffff"), accent);

  const ansi = (name) => flatten(pick(`terminal.ansi${name[0].toUpperCase()}${name.slice(1)}`) ?? ANSI[kind][name], bg);
  const semantic = (name, target = 3.0) => readable(ansi(name), bg, kind, target);

  const red = semantic("red");
  const green = semantic("green");
  // Amber says "look at this", so it is the editor's warning colour and not the
  // terminal's yellow: that one is VS Code's fallback for a theme that names
  // neither, and #e5e510 is a highlighter pen on every dot in the session list.
  const amber = readable(
    flatten(
      pick("list.warningForeground", "editorWarning.foreground", "terminal.ansiYellow") ??
        WARNING[kind],
      bg,
    ),
    bg,
    kind,
    3.0,
  );
  const blue = semantic("blue");
  const purple = semantic("magenta");
  const cyan = semantic("cyan");
  const orange = readable(mix(red, amber, 0.45), bg, kind, 3.0);

  const chip = (base) => ({
    bg: mix(base, bg, 0.72),
    fg: mix(base, toward, kind === "dark" ? 0.45 : 0.0) === base ? base : mix(base, toward, kind === "dark" ? 0.45 : 0.15),
  });
  const info = chip(blue);
  const head = chip(purple);

  const syn = {};
  for (const [token, queries] of Object.entries(SYNTAX_ROLES)) {
    const found = syntax(tokens, queries);
    syn[token] = found ? flatten(found, bg) : readable(mix(fg, bg, 0.2), bg, kind, 4.0);
  }

  return {
    id,
    label,
    kind,
    tokens: {
      "--bg": bg,
      "--bg-elevated": elevated,
      "--bg-panel": panel,
      "--bg-hover": hover,
      "--bg-active": active,
      "--border": border,
      "--fg": fg,
      "--fg-dim": dim,
      "--fg-bright": bright,
      "--accent": accent,
      "--accent-fg": accentFg,
      "--green": green,
      "--amber": amber,
      "--red": red,
      "--purple": purple,
      "--orange": orange,
      "--blue": blue,
      "--cyan": cyan,
      "--chip-bg": info.bg,
      "--chip-fg": info.fg,
      "--chip-head-bg": head.bg,
      "--chip-head-fg": head.fg,
      // The quiet end of the session list: done and seen, a grey glyph rather
      // than a coloured one. Fading `dim` most of the way to the background is
      // what makes it quiet, but on a low-contrast ground — Monokai Sun's warm
      // paper, where a warm grey shares the background's hue — that fade alone
      // lands near 2.5:1 and the reviewed tail stops being legible at glyph
      // size. It is floored at the same 3.0 the coloured states are held to, so
      // quiet stays a matter of chroma (grey against green, amber, blue) rather
      // than of being too faint to read.
      "--status-idle": readable(mix(dim, bg, 0.45), bg, kind, 3.0),
      "--track": alpha(toward, 0.12),
      "--scrollbar-thumb": alpha(toward, 0.35),
      "--scrollbar-thumb-hover": alpha(toward, 0.55),
      "--scrim": alpha("#000000", kind === "dark" ? 0.4 : 0.25),
      "--shadow": alpha("#000000", kind === "dark" ? 0.65 : 0.2),
      // `black` must never equal the background, or ESC[30m text is invisible.
      "--term-black": contrast(ansi("black"), bg) < 1.4 ? mix(ansi("black"), toward, 0.3) : ansi("black"),
      "--term-white": ansi("white"),
      "--term-bright-black": ansi("brightBlack"),
      "--term-bright-red": ansi("brightRed"),
      "--term-bright-green": ansi("brightGreen"),
      "--term-bright-yellow": ansi("brightYellow"),
      "--term-bright-blue": ansi("brightBlue"),
      "--term-bright-magenta": ansi("brightMagenta"),
      "--term-bright-cyan": ansi("brightCyan"),
      "--term-bright-white": ansi("brightWhite"),
      ...syn,
    },
  };
}

const built = THEMES.map(build);

/**
 * Check the invariants here rather than in a test.
 *
 * The palettes live only in the generated CSS — deliberately, so the app does
 * not also ship 700 hex strings in its JS bundle — which means the place that
 * writes them is the only place that can check them. A theme missing a token
 * does not fall back to a sensible default: it inherits whatever the previously
 * applied theme left on :root, so a switch would leak one colour from the theme
 * before it, and only on that one pane, and only sometimes.
 */
const reference = Object.keys(built[0].tokens).sort();
if (reference.length < 40) {
  throw new Error(`only ${reference.length} tokens — the app needs more than that`);
}
for (const theme of built) {
  const keys = Object.keys(theme.tokens).sort();
  const missing = reference.filter((key) => !keys.includes(key));
  const extra = keys.filter((key) => !reference.includes(key));
  if (missing.length || extra.length) {
    throw new Error(`${theme.id}: missing ${missing.join(",")} extra ${extra.join(",")}`);
  }
  for (const [name, value] of Object.entries(theme.tokens)) {
    // xterm reads these out with getComputedStyle and hands them to a canvas,
    // which cannot resolve a var() or a color-mix().
    if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) {
      throw new Error(`${theme.id} ${name}: ${value} is not a hex colour`);
    }
  }
  // Text is drawn on each of these pairs somewhere in the app. The floors are
  // the least any theme currently manages, rounded down, not a target: they
  // exist so the next white-on-white selection fails here and not in a
  // screenshot. High Contrast Dark's `--bg-active` was 1.0:1 before this.
  for (const [text, surface, floor] of [
    ["--fg", "--bg", 4.0],
    ["--fg-dim", "--bg", 4.0],
    ["--fg", "--bg-hover", 3.0],
    ["--fg", "--bg-elevated", 3.0],
    ["--fg-bright", "--bg-active", ACTIVE_FLOOR],
    ["--accent-fg", "--accent", 2.5],
  ]) {
    const ratio = contrast(theme.tokens[text], theme.tokens[surface]);
    if (ratio < floor) {
      throw new Error(`${theme.id}: ${text} on ${surface} is ${ratio.toFixed(2)}:1, under ${floor}:1`);
    }
  }
  // The rail and every sheet write `--fg-dim` on these, and a fixed floor is
  // the wrong shape for them: see DIM_FLOOR. A surface plain text has room on
  // owes quiet text the AA floor; one it does not owes nothing this can check.
  for (const surface of ["--bg-panel", "--bg-elevated"]) {
    if (contrast(theme.tokens["--fg"], theme.tokens[surface]) < DIM_HOST) continue;
    const ratio = contrast(theme.tokens["--fg-dim"], theme.tokens[surface]);
    if (ratio < DIM_FLOOR) {
      throw new Error(
        `${theme.id}: --fg-dim on ${surface} is ${ratio.toFixed(2)}:1, under ${DIM_FLOOR}:1`,
      );
    }
  }
}

const byId = Object.fromEntries(built.map((theme) => [theme.id, theme]));

const block = (selector, theme) =>
  `${selector} {\n` +
  Object.entries(theme.tokens)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n") +
  `\n}\n`;

const out =
  `/* Generated by scripts/gen-themes.mjs — do not edit by hand.\n` +
  `   Run \`npm run gen:themes\` to regenerate.\n\n` +
  `   Palettes are read out of the colour themes bundled with Visual Studio Code\n` +
  `   (MIT, Microsoft) and, for Solarized, Monokai, Kimbie and Tomorrow, the\n` +
  `   upstream palettes those themes package; Monokai++ (MIT, Davide Casella)\n` +
  `   and One Monokai (MIT, Joshua Azemoh) come from the copies of their\n` +
  `   extensions vendored under vendor/themes/. Only the mapping onto this\n` +
  `   app's tokens is ours; the colours are theirs. Monokai Sun is ours, from\n` +
  `   themes/ — see the README there.\n\n` +
  `   Fonts and metrics are NOT here — they live in styles.css, which is what a\n` +
  `   theme switch must leave alone. */\n\n` +
  `/* Default, and what \`follow desktop\` paints when the desktop is dark. */\n` +
  block(":root", byId["dark-plus"]) +
  `\n/* \`follow desktop\`, light. Scoped to :not([data-theme]) so an explicit\n` +
  `   choice always wins over the desktop's preference. */\n` +
  `@media (prefers-color-scheme: light) {\n` +
  block("  :root:not([data-theme])", byId["light-plus"])
    .split("\n")
    .map((line) => (line.startsWith("  :root") || line === "}" ? line : line && "  " + line))
    .join("\n")
    .replace(/^}$/m, "  }") +
  `}\n\n` +
  built.map((theme) => `/* ${theme.label} */\n` + block(`:root[data-theme="${theme.id}"]`, theme)).join("\n");

writeFileSync("src/themes.css", out);

writeFileSync(
  "src/lib/themeList.ts",
  `/* Generated by scripts/gen-themes.mjs — do not edit by hand. */\n\n` +
    `export interface ThemeInfo {\n  id: string;\n  label: string;\n  kind: "dark" | "light";\n}\n\n` +
    `export const THEME_LIST: readonly ThemeInfo[] = [\n` +
    built.map((t) => `  { id: "${t.id}", label: "${t.label}", kind: "${t.kind}" },`).join("\n") +
    `\n];\n`,
);

console.log(`wrote src/themes.css and src/lib/themeList.ts (${built.length} themes)`);
for (const theme of built) {
  const t = theme.tokens;
  console.log(
    `${theme.id.padEnd(20)} bg=${t["--bg"]} fg=${t["--fg"]} ` +
      `fg/bg=${contrast(t["--fg"], t["--bg"]).toFixed(1)} ` +
      `dim/bg=${contrast(t["--fg-dim"], t["--bg"]).toFixed(1)} ` +
      `comment/bg=${contrast(t["--syn-comment"], t["--bg"]).toFixed(1)}`,
  );
}
