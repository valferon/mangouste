/**
 * Which grammar a file gets, and loading it.
 *
 * Every grammar is its own chunk, fetched the first time a file wants it: the
 * registry below names over a hundred, and a window that only ever opens
 * TypeScript should not parse the other ones at launch.
 */

import { LanguageDescription, type LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

/**
 * Names and extensions the registry does not know, by the grammar to use.
 *
 * Mostly "this is really that": a lock file that is TOML, an `.env` that reads
 * like a properties file. A close grammar beats none, since what is wanted from
 * it is strings and comments told apart from the rest.
 */
const BY_NAME: Record<string, string> = {
  ".bash_aliases": "Shell",
  ".bash_profile": "Shell",
  ".bashrc": "Shell",
  ".babelrc": "JSON",
  ".dockerignore": "Properties files",
  ".editorconfig": "Properties files",
  ".env": "Properties files",
  ".eslintrc": "JSON",
  ".gitattributes": "Properties files",
  ".gitconfig": "Properties files",
  ".gitignore": "Properties files",
  ".gitmodules": "Properties files",
  ".npmrc": "Properties files",
  ".prettierrc": "JSON",
  ".profile": "Shell",
  ".zshrc": "Shell",
  "cargo.lock": "TOML",
  containerfile: "Dockerfile",
  "poetry.lock": "TOML",
  "uv.lock": "TOML",
};

const BY_EXTENSION: Record<string, string> = {
  cfg: "Properties files",
  conf: "Properties files",
  env: "Properties files",
  har: "JSON",
  hcl: "Properties files",
  json5: "JSON",
  jsonc: "JSON",
  jsonl: "JSON",
  mdx: "Markdown",
  service: "Properties files",
  tf: "Properties files",
  tfvars: "Properties files",
  timer: "Properties files",
  tpl: "YAML",
  webmanifest: "JSON",
  zsh: "Shell",
};

const named = (name: string): LanguageDescription | null =>
  languages.find((language) => language.name === name) ?? null;

/** The grammar for a path, by name alone. Null leaves the file plain. */
export function describeLanguage(path: string): LanguageDescription | null {
  const name = path.split(/[\\/]/).pop() ?? "";
  const lower = name.toLowerCase();
  const byName = BY_NAME[lower] ?? (lower.startsWith(".env.") ? "Properties files" : undefined);
  if (byName) return named(byName);
  // The registry first: it has filename patterns (`nginx*.conf`, `Dockerfile`)
  // that must win over a bare extension.
  const known = LanguageDescription.matchFilename(languages, name);
  if (known) return known;
  const dot = lower.lastIndexOf(".");
  const byExtension = dot >= 0 ? BY_EXTENSION[lower.slice(dot + 1)] : undefined;
  return byExtension ? named(byExtension) : null;
}

/**
 * Whether typing should open suggestions on its own.
 *
 * Not in prose. A list of every word used so far, popping up over a README as
 * you write it, is in the way; `Ctrl+Space` still asks for it.
 */
export function suggestsWhileTyping(path: string): boolean {
  const language = describeLanguage(path);
  return language !== null && language.name !== "Markdown";
}

/** The grammar, loaded. Null when there is none or its chunk did not arrive. */
export async function loadLanguage(path: string): Promise<LanguageSupport | null> {
  const language = describeLanguage(path);
  if (!language) return null;
  try {
    return await language.load();
  } catch {
    // Plain text is a readable answer to a grammar that failed to load.
    return null;
  }
}
