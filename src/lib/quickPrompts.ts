/**
 * Quick prompts: saved messages a rail button drops into the session in front.
 *
 * Text the same few requests keep needing ("commit and push", "tidy my mail")
 * typed once and replayed with a click. The list is a preference, so it is
 * shared by every window, and its reads go through the same validation as the
 * rest of the store: one hand-edited or half-written entry costs that entry,
 * never the list.
 */

import { parseCron } from "./cron";
import { KEYS, readJson, writeJson } from "./persist";

export interface QuickPrompt {
  id: string;
  /** What the button says. Never empty: a blank one is derived from `text`. */
  label: string;
  /** What lands in the composer. */
  text: string;
  /** Send straight away rather than leave it in the composer to read first. */
  submit: boolean;
  /** Always open a fresh session for it, rather than use the one in front. */
  newSession: boolean;
  /**
   * The repo that fresh session opens in. Null is "whichever repo is active",
   * and only means anything with `newSession`.
   */
  project: string | null;
  /**
   * Cron expression to run it on, while the app is open. A scheduled prompt is
   * always a new session that sends: at 3am there is no "session in front"
   * worth trusting, and nobody there to press Enter.
   */
  schedule: string | null;
  /**
   * A one-off run time, as an ISO timestamp. Fired once and then removed, and,
   * unlike a cron run, fired late when it came due while the app was closed: a
   * follow-up somebody asked for is still wanted an hour after its minute.
   * Ignored when `schedule` is set.
   */
  at: string | null;
  /**
   * The session a timed run goes to, by uuid, instead of a fresh one: a
   * follow-up in the conversation that asked for it. Null is a new session in
   * `project`.
   */
  session: string | null;
  /**
   * Who scheduled it, when a session did: its uuid, or `outside` for
   * `mangouste --mcp`. Null for a prompt made in the Prompts view. Sessions
   * can list and cancel only the prompts they made (see `sessionControl.ts`).
   */
  origin: string | null;
  /**
   * The permission mode its fresh session starts in, picked in the Prompts
   * view. Absent is the app-wide mode, or `default` for a prompt a session
   * scheduled (see `controlSpawnMode`). Only the editor sets it: a session
   * scheduling a prompt cannot, so it cannot hand its run a looser mode.
   */
  permissionMode?: PromptMode;
  /**
   * Kept on the list but not run by the clock. Only on a timed prompt, and
   * only ever `true` when present: an absent one is what every prompt was
   * before this existed. A click still runs it.
   */
  paused?: boolean;
}

/** The modes a prompt's session can be started in. */
export const PROMPT_MODES = ["default", "acceptEdits", "plan", "bypassPermissions"] as const;
export type PromptMode = (typeof PROMPT_MODES)[number];

const isMode = (value: unknown): value is PromptMode =>
  typeof value === "string" && (PROMPT_MODES as readonly string[]).includes(value);

/** Which of the pane's lists a prompt sits in. Also what reordering respects. */
export type PromptGroup = "here" | "new" | "scheduled" | "later";

export function groupOf(prompt: QuickPrompt): PromptGroup {
  if (prompt.schedule !== null) return "scheduled";
  if (prompt.at !== null) return "later";
  return prompt.newSession ? "new" : "here";
}

/** Runs on its own, from the schedule clock, rather than only on a click. */
export function isTimed(prompt: Pick<QuickPrompt, "schedule" | "at">): boolean {
  return prompt.schedule !== null || prompt.at !== null;
}

/** An ISO timestamp that names a real instant. */
export function isInstant(value: string): boolean {
  return value.trim() !== "" && !Number.isNaN(Date.parse(value));
}

/**
 * The prompt open in this window's editor with changes not saved yet.
 *
 * Module state because the two sides never meet: the editor is in the Prompts
 * pane and the clock is in App. One slot, since the pane opens one editor at a
 * time. Only this window's: the clock runs in one window, so an edit made in
 * another does not hold the run.
 */
let held: string | null = null;

/** Keep `id` from running while its editor has unsaved changes. */
export function holdPrompt(id: string): void {
  held = id;
}

/** Let `id` run again. Nothing to do when another prompt is held by now. */
export function releasePrompt(id: string): void {
  if (held === id) held = null;
}

export const heldPrompt = (): string | null => held;

/**
 * One-off prompts whose time has come, oldest first.
 *
 * All but `heldId`, the one being edited: running it would send the text that
 * is being replaced and take the row, the editor and what was typed with it.
 * Usually it was opened to push its time back. It is due again on the first
 * tick after the edit is saved or dropped, late rather than never. A paused one
 * waits the same way, until it is resumed.
 */
export function dueOneOffs(
  prompts: readonly QuickPrompt[],
  now: Date,
  heldId: string | null = null,
): QuickPrompt[] {
  return prompts
    .filter((prompt) => prompt.id !== heldId && !prompt.paused)
    .filter((prompt) => prompt.schedule === null && prompt.at !== null)
    .filter((prompt) => Date.parse(prompt.at!) <= now.getTime())
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
}

/**
 * What one attempt at a due one-off was an attempt at.
 *
 * A one-off that could not run is not tried again on every tick, and its id
 * was the whole memory of that. But an edit keeps the id: give the prompt a
 * repo, a session or a new time after it failed and it still counted as tried,
 * so it sat at "due now" until the next launch. Where and when it runs is what
 * was tried, so that is the key.
 */
export function attemptKey(prompt: QuickPrompt): string {
  return JSON.stringify([prompt.id, prompt.at, prompt.project, prompt.session]);
}

/**
 * Fired when this window writes the list. `storage` only reaches the *other*
 * windows, and the list is now also written from outside the pane (a session
 * scheduling a follow-up, a one-off removing itself once it has run).
 */
export const PROMPTS_CHANGED_EVENT = "mangouste:prompts-changed";

/** What the editor hands back; the id is the list's business. */
export type QuickPromptDraft = Omit<QuickPrompt, "id">;

export const PROMPTS_KEY = KEYS.prefs.quickPrompts;

export const newPromptId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** A button label is one line, and short enough to stay a button. */
const LABEL_MAX = 80;

/** The label a prompt gets when none was typed: its first non-blank line. */
export function deriveLabel(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  const trimmed = line.trim();
  return trimmed.length > LABEL_MAX ? `${trimmed.slice(0, LABEL_MAX - 1)}…` : trimmed;
}

function isPrompt(value: unknown): value is QuickPrompt {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    entry.id !== "" &&
    typeof entry.label === "string" &&
    typeof entry.text === "string" &&
    entry.text.trim() !== "" &&
    typeof entry.submit === "boolean" &&
    // Added after the first release: absent is the old behaviour, not corrupt.
    (entry.newSession === undefined || typeof entry.newSession === "boolean") &&
    (entry.project === undefined || entry.project === null || typeof entry.project === "string") &&
    (entry.schedule === undefined || entry.schedule === null || typeof entry.schedule === "string") &&
    (entry.at === undefined || entry.at === null || typeof entry.at === "string") &&
    (entry.session === undefined || entry.session === null || typeof entry.session === "string") &&
    (entry.origin === undefined || entry.origin === null || typeof entry.origin === "string")
  );
}

/**
 * Keep the entries that are prompts, once each.
 *
 * A repeated id would make two rows that edit and delete as one, so the second
 * of a pair is dropped rather than trusted.
 */
export function cleanPrompts(value: unknown): QuickPrompt[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const prompts: QuickPrompt[] = [];
  for (const entry of value) {
    if (!isPrompt(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    // A schedule that no longer parses (hand-edited, or from a newer build's
    // syntax) is dropped rather than left to never fire without saying so.
    const schedule = entry.schedule && parseCron(entry.schedule).ok ? entry.schedule.trim() : null;
    const at = !schedule && entry.at && isInstant(entry.at) ? entry.at : null;
    const session = (schedule || at) && entry.session ? entry.session : null;
    // Same rule as `normaliseDraft`: a mode only on a run that opens a fresh
    // session, judged on the cleaned entry rather than the raw one.
    const fresh = (entry.newSession ?? false) || schedule !== null || at !== null;
    prompts.push({
      id: entry.id,
      label: entry.label.trim() || deriveLabel(entry.text),
      text: entry.text,
      submit: entry.submit,
      newSession: entry.newSession ?? false,
      project: entry.project || null,
      schedule,
      at,
      session,
      origin: entry.origin || null,
      // An unknown mode (hand-edited, or a newer build's) falls back to the
      // default rather than costing the prompt.
      ...(fresh && newSessionMode({ permissionMode: entry.permissionMode, session })
        ? { permissionMode: entry.permissionMode }
        : {}),
      // Anything but `true` is running: a mangled flag must not be what quietly
      // stops a schedule, and one that runs when it should not is at least seen.
      ...((schedule || at) && entry.paused === true ? { paused: true } : {}),
    });
  }
  return prompts;
}

export function readPrompts(): QuickPrompt[] {
  return cleanPrompts(readJson<unknown>(PROMPTS_KEY, [], Array.isArray));
}

/**
 * When a cron last fired: the epoch minute, and for a schedule that names its
 * hours the local time it fired for. A bare number is an hourly schedule's, or
 * an entry written before the local time was kept.
 */
export type FiredEntry = number | { minute: number; local: string };

/** Prompt id to when its cron last fired. */
export type FiredLedger = Readonly<Record<string, FiredEntry>>;

const FIRED_KEY = KEYS.prefs.cronFired;

function isFiredEntry(value: unknown): value is FiredEntry {
  if (typeof value === "number") return true;
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.minute === "number" && typeof entry.local === "string";
}

function isLedger(value: unknown): value is FiredLedger {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(isFiredEntry)
  );
}

export function readFired(): FiredLedger {
  return readJson<FiredLedger>(FIRED_KEY, {}, isLedger);
}

export function writeFired(ledger: FiredLedger): void {
  writeJson(FIRED_KEY, ledger);
}

/** The most any zone puts its clocks back by, in minutes. Nearly all use 60. */
const CLOCK_BACK_MAX_MIN = 120;

/**
 * Claim `minute` for prompt `id`: the ledger to write when it has not fired
 * yet in that minute, or null when it has.
 *
 * `local` is the local time as `YYYY-MM-DDTHH:MM`, given for a schedule that
 * names its hours. When the clocks go back that hour comes round twice, an
 * epoch hour apart, and the second pass is refused: its local time is one the
 * prompt has already been past. Only this soon after, because a flight west
 * also turns the clock back, and nine in the morning there is a new morning.
 *
 * Entries for prompts no longer in `liveIds` are dropped on the way, so a
 * deleted prompt does not keep its row forever.
 */
export function claimMinute(
  ledger: FiredLedger,
  id: string,
  minute: number,
  liveIds: ReadonlySet<string>,
  local: string | null = null,
): FiredLedger | null {
  const last = ledger[id];
  const lastMinute = typeof last === "object" ? last.minute : (last ?? -1);
  if (lastMinute >= minute) return null;
  const lastLocal = typeof last === "object" ? last.local : null;
  if (
    local !== null &&
    lastLocal !== null &&
    local <= lastLocal &&
    minute - lastMinute <= CLOCK_BACK_MAX_MIN
  ) {
    return null;
  }
  const kept = Object.fromEntries(Object.entries(ledger).filter(([key]) => liveIds.has(key)));
  return { ...kept, [id]: local === null ? minute : { minute, local } };
}

export function writePrompts(prompts: readonly QuickPrompt[]): void {
  writeJson(PROMPTS_KEY, prompts);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROMPTS_CHANGED_EVENT));
}

/**
 * Normalise what the editor produced. Null when there is nothing to save, or
 * when the schedule does not parse.
 */
export function normaliseDraft(draft: QuickPromptDraft): QuickPromptDraft | null {
  if (draft.text.trim() === "") return null;
  const schedule = draft.schedule?.trim() || null;
  if (schedule && !parseCron(schedule).ok) return null;
  // A cron schedule replaces a one-off time; it never runs alongside one.
  const at = !schedule && draft.at && isInstant(draft.at) ? draft.at : null;
  const timed = schedule !== null || at !== null;
  const newSession = draft.newSession || timed;
  return {
    label: draft.label.trim() || deriveLabel(draft.text),
    text: draft.text,
    submit: draft.submit || timed,
    newSession,
    project: newSession ? draft.project || null : null,
    schedule,
    at,
    session: timed ? draft.session || null : null,
    // Kept through an edit, so the session that made it can still cancel it.
    origin: draft.origin ?? null,
    ...(newSession && newSessionMode(draft) ? { permissionMode: draft.permissionMode } : {}),
    // Through an edit too: fixing the text of a paused prompt is not a request
    // to start it again.
    ...(timed && draft.paused ? { paused: true } : {}),
  };
}

/**
 * Whether a prompt's `permissionMode` means anything: a known mode, on a
 * prompt that opens a fresh session. A follow-up goes to a session already
 * running in its own mode.
 */
function newSessionMode(entry: {
  permissionMode?: unknown;
  session?: unknown;
}): entry is { permissionMode: PromptMode } {
  return isMode(entry.permissionMode) && !entry.session;
}

export function addPrompt(
  prompts: readonly QuickPrompt[],
  draft: QuickPromptDraft,
  id: string,
): QuickPrompt[] {
  const clean = normaliseDraft(draft);
  return clean ? [...prompts, { id, ...clean }] : [...prompts];
}

export function updatePrompt(
  prompts: readonly QuickPrompt[],
  id: string,
  draft: QuickPromptDraft,
): QuickPrompt[] {
  const clean = normaliseDraft(draft);
  if (!clean) return [...prompts];
  return prompts.map((prompt) => (prompt.id === id ? { id, ...clean } : prompt));
}

export function removePrompt(prompts: readonly QuickPrompt[], id: string): QuickPrompt[] {
  return prompts.filter((prompt) => prompt.id !== id);
}

/**
 * Pause or resume the timed prompts in `ids`.
 *
 * Untimed ones are left as they are, so a repo's whole list can be handed over.
 * The flag is dropped on resume, not set to false: see `QuickPrompt.paused`.
 */
export function setPaused(
  prompts: readonly QuickPrompt[],
  ids: ReadonlySet<string>,
  paused: boolean,
): QuickPrompt[] {
  return prompts.map((prompt) => {
    if (!ids.has(prompt.id) || !isTimed(prompt)) return prompt;
    const { paused: _, ...running } = prompt;
    return paused ? { ...running, paused: true } : running;
  });
}

/**
 * Swap a prompt with its neighbour in the same group.
 *
 * The pane shows "this session", "new session" and scheduled prompts as three
 * lists, so the
 * neighbour is the next one the user can see, not the next one stored: swapping
 * across groups would be a move that changes nothing on screen. Off either end
 * is a no-op, not a wrap.
 */
export function movePrompt(
  prompts: readonly QuickPrompt[],
  id: string,
  delta: -1 | 1,
): QuickPrompt[] {
  const from = prompts.findIndex((prompt) => prompt.id === id);
  if (from < 0) return [...prompts];
  const group = groupOf(prompts[from]);
  let to = from + delta;
  while (to >= 0 && to < prompts.length && groupOf(prompts[to]) !== group) to += delta;
  if (to < 0 || to >= prompts.length) return [...prompts];
  const next = [...prompts];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/**
 * Where a prompt lands in a composer that already holds a draft.
 *
 * Appended on a line of its own rather than replacing: a click must never be
 * the thing that throws away half a message.
 */
export function appendToDraft(draft: string, text: string): string {
  if (draft.trim() === "") return text;
  return `${draft.replace(/\s+$/, "")}\n${text}`;
}

/**
 * A prompt on its way into one pane.
 *
 * `token` is what makes it a request rather than a value: the same prompt
 * clicked twice is two pastes, and a pane re-rendering with a request it has
 * already served must not paste it again.
 */
export interface PasteRequest {
  token: number;
  text: string;
  submit: boolean;
}

/**
 * A turn for one pane that bypasses its composer: a run nobody clicked (a
 * follow-up arriving in a session someone may be typing in), where appending
 * to the draft would send their half-message too.
 *
 * Kept as a list per pane, not one slot like `PasteRequest`: two follow-ups due
 * in the same tick land in one render, and a slot would keep only the second.
 */
export interface DirectRequest {
  token: number;
  text: string;
}

/** How many direct requests a pane's list keeps. Served ones are history. */
export const DIRECT_KEEP = 20;

/**
 * A copy of a prompt to open in the editor as a new one. Never a follow-up and
 * never a session's: the copy is the user's own, run in a fresh session.
 *
 * Dropping the origin also drops the clamp `controlSpawnMode` holds a session's
 * prompt to, so text a model wrote would run on the app-wide mode — bypass,
 * possibly — after one click. A copy of such a prompt starts on `default`
 * instead, picked in the editor where the user can see it and loosen it.
 *
 * A copy of a paused prompt is not paused: it is being made to run.
 */
export function duplicateDraft(prompt: QuickPrompt): QuickPromptDraft {
  const { id: _, paused: __, ...rest } = prompt;
  const clamped = prompt.origin !== null && !prompt.permissionMode;
  return {
    ...rest,
    label: `${prompt.label} (copy)`,
    newSession: prompt.newSession || prompt.session !== null,
    session: null,
    origin: null,
    ...(clamped ? { permissionMode: "default" as const } : {}),
  };
}

/** What an export file says it is, so an import can tell one from any JSON. */
const EXPORT_KIND = "mangouste.prompts";

/**
 * The prompts as a file to keep or hand on. Ids, follow-up sessions and
 * origins are left out: they only mean anything in this app on this machine.
 */
export function exportPrompts(prompts: readonly QuickPrompt[]): string {
  const portable = prompts.map(({ id: _, session: __, origin: ___, ...rest }) => rest);
  return `${JSON.stringify({ kind: EXPORT_KIND, version: 1, prompts: portable }, null, 2)}\n`;
}

export type ImportResult =
  | { ok: true; prompts: QuickPromptDraft[]; expired: number }
  | { ok: false; error: string };

/**
 * Read an export back as drafts, through the same checks as the stored list:
 * an entry that is not a prompt costs that entry. A bare array is taken too.
 * One-offs whose time has passed are left out and counted: a late one-off
 * fires as soon as it is seen, and an old file is not a request to run them.
 */
export function parseImport(text: string, now: Date): ImportResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  const list =
    Array.isArray(value)
      ? value
      : typeof value === "object" && value !== null && (value as Record<string, unknown>).kind === EXPORT_KIND
        ? (value as Record<string, unknown>).prompts
        : null;
  if (!Array.isArray(list)) return { ok: false, error: "not a mangouste prompts file" };
  // Stand-in ids so `cleanPrompts` can check the entries; the real ones are
  // given when they join the list.
  const withIds = list.map((entry, at) =>
    typeof entry === "object" && entry !== null ? { ...entry, id: `import-${at}` } : entry,
  );
  const valid = cleanPrompts(withIds);
  const live = valid.filter((prompt) => prompt.at === null || Date.parse(prompt.at) > now.getTime());
  const prompts = live.map(({ id: _, ...rest }) => ({ ...rest, session: null, origin: null }));
  if (prompts.length === 0) return { ok: false, error: "no prompts to import in it" };
  return { ok: true, prompts, expired: valid.length - live.length };
}

/**
 * The mode an imported draft lands with.
 *
 * The file's own mode only when asked: a shared file must not bring a cron run
 * in `bypassPermissions` that nobody chose. Dropping it is not enough for a
 * timed one, though, since absent means the app-wide mode, which may be bypass
 * itself — so a timed import starts on `default`, visible in its editor, and an
 * untimed one (which only runs when clicked) keeps following the app.
 */
export function importedMode(draft: QuickPromptDraft, keepModes: boolean): PromptMode | undefined {
  if (keepModes && draft.permissionMode) return draft.permissionMode;
  return isTimed(draft) ? "default" : undefined;
}

/**
 * Add imported drafts to the list, each under a new id.
 *
 * Timed ones stop at `maxTimed` across the whole list, the cap a session
 * scheduling through `sessionControl` is held to: a file is no more trusted
 * than a session, and fifty crons a minute is not a thing anyone imports on
 * purpose. The caller counts what was left out from the length.
 */
export function importPrompts(
  prompts: readonly QuickPrompt[],
  drafts: readonly QuickPromptDraft[],
  keepModes: boolean,
  newId: () => string,
  maxTimed = Number.POSITIVE_INFINITY,
): QuickPrompt[] {
  let timed = prompts.filter(isTimed).length;
  return drafts.reduce<QuickPrompt[]>((list, draft) => {
    if (isTimed(draft)) {
      if (timed >= maxTimed) return list;
      timed += 1;
    }
    const { permissionMode: _, ...rest } = draft;
    const mode = importedMode(draft, keepModes);
    return addPrompt(list, mode ? { ...rest, permissionMode: mode } : rest, newId());
  }, [...prompts]);
}

/** An ISO instant as a `datetime-local` value, in local time to the minute. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` value back to an ISO instant, or null when it is incomplete. */
export function fromLocalInput(value: string): string | null {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

/**
 * A typed time of day, read leniently: `9`, `930`, `9:30`, `09h30`, `21.05`.
 * Null for anything that is not a real time.
 */
export function parseClock(text: string): { hour: number; minute: number } | null {
  const match = /^\s*(\d{1,2})(?:\s*[:h.]?\s*(\d{2}))?\s*h?\s*$/i.exec(text);
  if (!match) {
    // `930` and `0930`: the hour is whatever the last two digits are not.
    const packed = /^\s*(\d{1,2})(\d{2})\s*$/.exec(text);
    if (!packed) return null;
    return clockOf(Number(packed[1]), Number(packed[2]));
  }
  return clockOf(Number(match[1]), match[2] === undefined ? 0 : Number(match[2]));
}

const clockOf = (hour: number, minute: number) =>
  hour < 24 && minute < 60 ? { hour, minute } : null;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** An ISO instant as a local `YYYY-MM-DD` day and `HH:MM` time, or blanks. */
export function splitLocal(iso: string | null): { day: string; clock: string } {
  const local = iso ? toLocalInput(iso) : "";
  if (!local) return { day: "", clock: "" };
  const [day, clock] = local.split("T");
  return { day, clock };
}

/** A local day and a typed time back to an ISO instant, or null while either is incomplete. */
export function joinLocal(day: string, clock: string): string | null {
  const time = parseClock(clock);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !time) return null;
  return fromLocalInput(`${day}T${pad2(time.hour)}:${pad2(time.minute)}`);
}

/** Today, as a local `YYYY-MM-DD`. */
export function localDay(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** One-click times for a one-off, soonest first. */
export function onceShortcuts(now: Date): Array<readonly [label: string, iso: string]> {
  const at = (days: number, hour: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0);
    return date.toISOString();
  };
  const inHour = new Date(now.getTime() + 60 * 60_000);
  inHour.setSeconds(0, 0);
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  const shortcuts: Array<readonly [string, string]> = [["In 1 hour", inHour.toISOString()]];
  if (now.getHours() < 18) shortcuts.push(["Today 18:00", at(0, 18)]);
  shortcuts.push(["Tomorrow 9:00", at(1, 9)]);
  if (toMonday !== 1) shortcuts.push(["Monday 9:00", at(toMonday, 9)]);
  return shortcuts;
}
