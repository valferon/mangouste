import { afterEach, describe, expect, it, vi } from "vitest";
import { cronMatches, parseCron } from "./cron";
import {
  addPrompt,
  appendToDraft,
  attemptKey,
  claimMinute,
  cleanPrompts,
  deriveLabel,
  dueOneOffs,
  duplicateDraft,
  exportPrompts,
  fromLocalInput,
  joinLocal,
  onceShortcuts,
  parseClock,
  splitLocal,
  groupOf,
  heldPrompt,
  holdPrompt,
  importPrompts,
  parseImport,
  readFired,
  releasePrompt,
  toLocalInput,
  movePrompt,
  normaliseDraft,
  removePrompt,
  setPaused,
  updatePrompt,
  type FiredLedger,
  type QuickPrompt,
} from "./quickPrompts";

const prompt = (id: string, overrides: Partial<QuickPrompt> = {}): QuickPrompt => ({
  id,
  label: id,
  text: `text ${id}`,
  submit: false,
  newSession: false,
  project: null,
  schedule: null,
  at: null,
  session: null,
  origin: null,
  ...overrides,
});

describe("deriveLabel", () => {
  it("takes the first non-blank line", () => {
    expect(deriveLabel("\n  \n  check my mail\nthen more")).toBe("check my mail");
  });

  it("clips a long line", () => {
    const label = deriveLabel("x".repeat(200));
    expect(label.length).toBe(80);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("cleanPrompts", () => {
  it("is empty for anything that is not an array", () => {
    expect(cleanPrompts(null)).toEqual([]);
    expect(cleanPrompts({ id: "a" })).toEqual([]);
  });

  it("drops malformed entries and keeps the rest", () => {
    const good = prompt("a");
    expect(
      cleanPrompts([good, { id: "b" }, null, { ...prompt("c"), text: "   " }, "x"]),
    ).toEqual([good]);
  });

  it("drops a repeated id", () => {
    expect(cleanPrompts([prompt("a"), prompt("a", { label: "other" })])).toEqual([prompt("a")]);
  });

  it("reads an entry saved before new-session prompts existed", () => {
    const { newSession: _n, project: _p, schedule: _s, ...old } = prompt("a");
    expect(cleanPrompts([old])).toEqual([prompt("a")]);
  });

  it("drops an entry whose project is not a path", () => {
    expect(cleanPrompts([{ ...prompt("a"), project: 3 }])).toEqual([]);
  });

  it("fills a blank label from the text", () => {
    expect(cleanPrompts([prompt("a", { label: " ", text: "do it" })])[0].label).toBe("do it");
  });
});

describe("normaliseDraft", () => {
  it("refuses an empty text", () => {
    expect(normaliseDraft({ label: "x", text: " \n ", submit: true, newSession: false, project: null, schedule: null, at: null, session: null, origin: null })).toBeNull();
  });

  it("trims the label and keeps the text verbatim", () => {
    expect(
      normaliseDraft({ label: "  go ", text: "  a\nb ", submit: true, newSession: false, project: null, schedule: null, at: null, session: null, origin: null }),
    ).toEqual({ label: "go", text: "  a\nb ", submit: true, newSession: false, project: null, schedule: null, at: null, session: null, origin: null });
  });

  it("keeps a project only for a new-session prompt", () => {
    const draft = { label: "", text: "x", submit: false, project: "/repo", schedule: null, at: null, session: null, origin: null };
    expect(normaliseDraft({ ...draft, newSession: true })?.project).toBe("/repo");
    expect(normaliseDraft({ ...draft, newSession: false })?.project).toBeNull();
  });
});

describe("schedules", () => {
  const base = { label: "", text: "x", submit: false, newSession: false, project: "/r", at: null, session: null, origin: null };

  it("makes a scheduled prompt a new session that sends", () => {
    expect(normaliseDraft({ ...base, schedule: " 0 9 * * 1-5 " })).toEqual({
      label: "x",
      text: "x",
      submit: true,
      newSession: true,
      project: "/r",
      schedule: "0 9 * * 1-5",
      at: null,
      session: null,
      origin: null,
    });
  });

  it("refuses a schedule that does not parse", () => {
    expect(normaliseDraft({ ...base, schedule: "every morning" })).toBeNull();
  });

  it("treats a blank schedule as none", () => {
    expect(normaliseDraft({ ...base, schedule: "  " })?.schedule).toBeNull();
  });

  it("drops a stored schedule that no longer parses, keeping the prompt", () => {
    expect(cleanPrompts([prompt("a", { schedule: "nope" })])).toEqual([prompt("a")]);
  });

  it("groups a scheduled prompt apart, even though it is a new session", () => {
    expect(groupOf(prompt("a", { newSession: true, schedule: "@daily" }))).toBe("scheduled");
    expect(groupOf(prompt("a", { newSession: true }))).toBe("new");
    expect(groupOf(prompt("a"))).toBe("here");
  });

  it("groups a one-off apart from what repeats", () => {
    expect(groupOf(prompt("a", { newSession: true, at: "2026-11-10T09:30:00Z" }))).toBe("later");
  });
});

describe("list edits", () => {
  const list = [prompt("a"), prompt("b"), prompt("c")];

  it("adds at the end without touching the input", () => {
    const next = addPrompt(list, { label: "", text: "new one", submit: true, newSession: false, project: null, schedule: null, at: null, session: null, origin: null }, "d");
    expect(next.map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
    expect(next[3]).toEqual(prompt("d", { label: "new one", text: "new one", submit: true }));
    expect(list).toHaveLength(3);
  });

  it("does not add an empty prompt", () => {
    expect(addPrompt(list, { label: "x", text: "", submit: false, newSession: false, project: null, schedule: null, at: null, session: null, origin: null }, "d")).toEqual(list);
  });

  it("updates in place", () => {
    const next = updatePrompt(list, "b", {
      label: "B",
      text: "bee",
      submit: true,
      newSession: true,
      project: "/r",
      schedule: null,
      at: null,
      session: null,
      origin: null,
    });
    expect(next[1]).toEqual(prompt("b", { label: "B", text: "bee", submit: true, newSession: true, project: "/r" }));
    expect(list[1]).toEqual(prompt("b"));
  });

  it("removes by id", () => {
    expect(removePrompt(list, "b").map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("moves past prompts of the other group", () => {
    const mixed = [prompt("a"), prompt("n", { newSession: true }), prompt("b")];
    expect(movePrompt(mixed, "b", -1).map((p) => p.id)).toEqual(["b", "n", "a"]);
    expect(movePrompt(mixed, "n", 1)).toEqual(mixed);
  });

  it("moves within bounds and stops at the ends", () => {
    expect(movePrompt(list, "b", -1).map((p) => p.id)).toEqual(["b", "a", "c"]);
    expect(movePrompt(list, "b", 1).map((p) => p.id)).toEqual(["a", "c", "b"]);
    expect(movePrompt(list, "a", -1)).toEqual(list);
    expect(movePrompt(list, "c", 1)).toEqual(list);
    expect(movePrompt(list, "zz", 1)).toEqual(list);
  });
});

describe("appendToDraft", () => {
  it("replaces an empty draft", () => {
    expect(appendToDraft("  ", "hello")).toBe("hello");
  });

  it("appends on its own line", () => {
    expect(appendToDraft("half a thought \n", "hello")).toBe("half a thought\nhello");
  });
});

describe("claimMinute", () => {
  const live = new Set(["a", "b"]);

  it("fires a cron once per minute, whichever window asks second", () => {
    const first = claimMinute({}, "a", 100, live);
    expect(first).toEqual({ a: 100 });
    // The window that took over mid-minute reads the same store.
    expect(claimMinute(first ?? {}, "a", 100, live)).toBeNull();
    expect(claimMinute(first ?? {}, "a", 101, live)).toEqual({ a: 101 });
  });

  it("drops the entries of prompts that are gone", () => {
    expect(claimMinute({ gone: 5, b: 7 }, "a", 100, live)).toEqual({ a: 100, b: 7 });
  });
});

/**
 * The night the clocks go back has one hour twice. Keyed on the epoch minute
 * alone, a daily prompt set inside it started two sessions.
 */
describe("claimMinute when the clocks go back", () => {
  afterEach(() => vi.unstubAllEnvs());

  /** Every minute `expression` is claimed on from 00:00Z to 03:00Z, as UTC times. */
  const claims = (expression: string): string[] => {
    vi.stubEnv("TZ", "Europe/Paris");
    const parsed = parseCron(expression);
    if (!parsed.ok) throw new Error(parsed.error);
    const start = Date.parse("2026-10-25T00:00:00Z");
    let ledger: FiredLedger = {};
    const fired: string[] = [];
    for (let step = 0; step < 180; step += 1) {
      const now = new Date(start + step * 60_000);
      if (!cronMatches(parsed.cron, now)) continue;
      const minute = now.getTime() / 60_000;
      const local = parsed.cron.hourAny ? null : toLocalInput(now.toISOString());
      const claimed = claimMinute(ledger, "a", minute, new Set(["a"]), local);
      if (!claimed) continue;
      ledger = claimed;
      fired.push(now.toISOString().slice(11, 16));
    }
    return fired;
  };

  it("claims a fixed hour once", () => {
    expect(claims("30 2 * * *")).toEqual(["00:30"]);
  });

  it("claims each minute of a fixed hour once, not only the last one", () => {
    expect(claims("0,30 2 * * *")).toEqual(["00:00", "00:30"]);
  });

  it("claims both passes for an hourly prompt", () => {
    expect(claims("30 * * * *")).toEqual(["00:30", "01:30", "02:30"]);
    expect(claims("30 */1 * * *")).toEqual(["00:30", "01:30", "02:30"]);
  });

  it("runs again at the same local time after a flight west", () => {
    // 09:00 in Paris, then 09:00 in New York six hours later: a new morning
    // for the person, not the repeated hour.
    const live = new Set(["a"]);
    const paris = claimMinute({}, "a", 1000, live, "2026-11-10T09:00");
    expect(claimMinute(paris!, "a", 1360, live, "2026-11-10T09:00")).not.toBeNull();
  });

  it("reads a ledger written before local times were kept", () => {
    const stored = JSON.stringify({ a: 100, b: { minute: 101, local: "2026-10-25T02:30" } });
    vi.stubGlobal("localStorage", { getItem: () => stored });
    expect(readFired()).toEqual({ a: 100, b: { minute: 101, local: "2026-10-25T02:30" } });
    expect(claimMinute(readFired(), "a", 100, new Set(["a"]), "2026-10-25T02:30")).toBeNull();
    expect(claimMinute(readFired(), "a", 101, new Set(["a"]), "2026-10-25T02:31")).not.toBeNull();
    vi.unstubAllGlobals();
  });
});

/**
 * A one-off coming due under an open editor sent the old text, left the list
 * and took the editor with it, along with everything typed there.
 */
describe("holding a one-off that is being edited", () => {
  const now = new Date("2026-11-16T09:00:30.000Z");
  const list = [
    prompt("a", { at: "2026-11-16T09:00:00.000Z" }),
    prompt("b", { at: "2026-11-16T08:00:00.000Z" }),
  ];
  const due = () => dueOneOffs(list, now, heldPrompt()).map((entry) => entry.id);

  it("leaves it out while held, and only it", () => {
    holdPrompt("a");
    expect(due()).toEqual(["b"]);
    releasePrompt("a");
    expect(due()).toEqual(["b", "a"]);
  });

  it("is not released by an editor that has since closed on another prompt", () => {
    holdPrompt("b");
    releasePrompt("a");
    expect(heldPrompt()).toBe("b");
    releasePrompt("b");
    expect(heldPrompt()).toBeNull();
  });
});

describe("pausing", () => {
  const now = new Date("2026-11-16T09:00:30.000Z");
  const daily = prompt("daily", { schedule: "0 9 * * *", submit: true, newSession: true });
  const once = prompt("once", { at: "2026-11-16T09:00:00.000Z", submit: true, newSession: true });
  const button = prompt("button");

  it("touches only the timed prompts it is given", () => {
    const next = setPaused([daily, once, button], new Set(["daily", "button"]), true);
    expect(next.map((entry) => entry.paused)).toEqual([true, undefined, undefined]);
    expect(daily.paused).toBeUndefined();
  });

  it("leaves no trace on resume", () => {
    const paused = setPaused([daily], new Set(["daily"]), true);
    expect(setPaused(paused, new Set(["daily"]), false)).toEqual([daily]);
  });

  it("keeps a due one-off from running until it is resumed", () => {
    const paused = setPaused([once], new Set(["once"]), true);
    expect(dueOneOffs(paused, now)).toEqual([]);
    expect(dueOneOffs(setPaused(paused, new Set(["once"]), false), now)).toEqual([once]);
  });

  it("survives a round trip through the store, and only as true", () => {
    const stored = (paused: unknown) => cleanPrompts([{ ...daily, paused }])[0];
    expect(stored(true).paused).toBe(true);
    for (const other of [false, "yes", 1, null, undefined]) expect(stored(other)).toEqual(daily);
    expect(cleanPrompts([{ ...button, paused: true }])[0].paused).toBeUndefined();
  });

  it("survives an edit, and goes when the prompt stops being timed", () => {
    const [paused] = setPaused([daily], new Set(["daily"]), true);
    expect(updatePrompt([paused], "daily", { ...paused, text: "new" })[0]).toMatchObject({ text: "new", paused: true });
    expect(updatePrompt([paused], "daily", { ...paused, schedule: null })[0].paused).toBeUndefined();
  });

  it("goes with an export, and not with a copy", () => {
    const [paused] = setPaused([daily], new Set(["daily"]), true);
    const read = parseImport(exportPrompts([paused]), now);
    expect(read.ok && read.prompts[0].paused).toBe(true);
    expect(read.ok && importPrompts([], read.prompts, false, () => "x")[0].paused).toBe(true);
    expect(duplicateDraft(paused).paused).toBeUndefined();
  });
});

describe("attemptKey", () => {
  const due = prompt("a", { at: "2026-11-16T09:00:00.000Z", submit: true });

  it("is the same for the same prompt, so a failed one-off is not retried every tick", () => {
    expect(attemptKey(due)).toBe(attemptKey({ ...due }));
    // What it says is not what was tried: where and when it runs is.
    expect(attemptKey({ ...due, text: "reworded", label: "renamed" })).toBe(attemptKey(due));
  });

  /**
   * An edit keeps the id. Keyed by id alone, a one-off given a repo, a session
   * or a new time after it had failed still counted as tried, and sat at "due
   * now" until the next launch.
   */
  it("changes when the prompt is given somewhere or sometime else to run", () => {
    const tried = attemptKey(due);
    expect(attemptKey({ ...due, project: "/home/user/repo" })).not.toBe(tried);
    expect(attemptKey({ ...due, session: "279b648d-896f-4ac8-9101-604cf933626f" })).not.toBe(tried);
    expect(attemptKey({ ...due, at: "2026-11-16T09:10:00.000Z" })).not.toBe(tried);
  });

  it("tells two prompts apart", () => {
    expect(attemptKey(prompt("b", { at: due.at }))).not.toBe(attemptKey(due));
  });
});

describe("permissionMode", () => {
  it("is kept on a prompt that opens a fresh session", () => {
    const [kept] = cleanPrompts([prompt("a", { newSession: true, permissionMode: "bypassPermissions" })]);
    expect(kept.permissionMode).toBe("bypassPermissions");
  });

  it("drops an unknown mode but keeps the prompt", () => {
    const [kept] = cleanPrompts([{ ...prompt("a"), permissionMode: "yolo" }]);
    expect(kept).toBeDefined();
    expect(kept.permissionMode).toBeUndefined();
  });

  it("means nothing for a follow-up into a running session", () => {
    const draft = { ...prompt("a", { at: "2026-10-19T09:00:00.000Z", session: "s-1", permissionMode: "acceptEdits" }) };
    expect(normaliseDraft(draft)!.permissionMode).toBeUndefined();
  });

  it("means nothing for a prompt that pastes into the session in front", () => {
    expect(normaliseDraft(prompt("a", { permissionMode: "plan" }))!.permissionMode).toBeUndefined();
  });
});

describe("cleanPrompts permission modes", () => {
  it("keeps a mode only where a fresh session opens", () => {
    const [plain, fresh] = cleanPrompts([
      prompt("a", { permissionMode: "plan" }),
      prompt("b", { newSession: true, permissionMode: "plan" }),
    ]);
    expect(plain.permissionMode).toBeUndefined();
    expect(fresh.permissionMode).toBe("plan");
  });
});

describe("duplicateDraft", () => {
  it("is the user's own copy, never a follow-up or a session's", () => {
    const copy = duplicateDraft(
      prompt("a", { label: "check", at: "2026-10-20T09:00:00.000Z", session: "s-1", origin: "s-1" }),
    );
    expect(copy).toMatchObject({ label: "check (copy)", session: null, origin: null, newSession: true });
    expect(copy).not.toHaveProperty("id");
  });

  it("keeps a session's prompt off the app-wide mode", () => {
    expect(duplicateDraft(prompt("a", { origin: "s-1" })).permissionMode).toBe("default");
    expect(duplicateDraft(prompt("a", { origin: "s-1", permissionMode: "plan" })).permissionMode).toBe(
      "plan",
    );
    expect(duplicateDraft(prompt("a")).permissionMode).toBeUndefined();
  });
});

describe("export and import", () => {
  const NOW = new Date("2026-10-19T12:00:00.000Z");
  let ids = 0;
  const newId = () => `n${++ids}`;

  it("round-trips, under new ids, without sessions or origins", () => {
    const list = [
      prompt("a", { submit: true }),
      prompt("b", { schedule: "0 9 * * *", newSession: true, submit: true, origin: "s-1", project: "/r" }),
    ];
    const parsed = parseImport(exportPrompts(list), NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const imported = importPrompts([], parsed.prompts, false, newId);
    expect(imported.map((p) => p.label)).toEqual(["a", "b"]);
    expect(imported.every((p) => p.origin === null && p.session === null)).toBe(true);
    expect(imported.map((p) => p.id)).not.toContain("a");
    expect(imported[1].schedule).toBe("0 9 * * *");
  });

  it("drops permission modes unless asked to keep them", () => {
    const text = exportPrompts([prompt("a", { newSession: true, permissionMode: "bypassPermissions" })]);
    const parsed = parseImport(text, NOW);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(importPrompts([], parsed.prompts, false, newId)[0].permissionMode).toBeUndefined();
    expect(importPrompts([], parsed.prompts, true, newId)[0].permissionMode).toBe("bypassPermissions");
  });

  it("starts a timed import on default rather than the app-wide mode", () => {
    const text = exportPrompts([
      prompt("cron", { newSession: true, submit: true, schedule: "* * * * *", permissionMode: "bypassPermissions" }),
    ]);
    const parsed = parseImport(text, NOW);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(importPrompts([], parsed.prompts, false, newId)[0].permissionMode).toBe("default");
  });

  it("stops timed imports at the cap, counting the ones already held", () => {
    const text = exportPrompts([
      prompt("t1", { newSession: true, schedule: "@daily" }),
      prompt("t2", { newSession: true, schedule: "@daily" }),
      prompt("plain"),
    ]);
    const parsed = parseImport(text, NOW);
    if (!parsed.ok) throw new Error(parsed.error);
    const held = [prompt("x", { schedule: "@hourly" })];
    const imported = importPrompts(held, parsed.prompts, false, newId, 2);
    expect(imported.map((p) => p.label)).toEqual(["x", "t1", "plain"]);
  });

  it("leaves out one-offs already past, and counts them", () => {
    const text = exportPrompts([
      prompt("old", { at: "2026-10-18T09:00:00.000Z", newSession: true, submit: true }),
      prompt("soon", { at: "2026-10-20T09:00:00.000Z", newSession: true, submit: true }),
    ]);
    const parsed = parseImport(text, NOW);
    expect(parsed.ok && parsed.prompts.map((p) => p.label)).toEqual(["soon"]);
    expect(parsed.ok && parsed.expired).toBe(1);
  });

  it("refuses what is not a prompts file", () => {
    expect(parseImport("nope", NOW).ok).toBe(false);
    expect(parseImport('{"prompts": []}', NOW).ok).toBe(false);
    expect(parseImport("[]", NOW).ok).toBe(false);
  });

  it("takes a bare array, dropping entries that are not prompts", () => {
    const parsed = parseImport(JSON.stringify([{ label: "x", text: "hi", submit: false }, { text: 3 }]), NOW);
    expect(parsed.ok && parsed.prompts.map((p) => p.text)).toEqual(["hi"]);
  });
});

describe("datetime-local values", () => {
  it("round-trip to the minute", () => {
    const iso = "2026-10-20T09:30:00.000Z";
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });

  it("an empty value is no time", () => {
    expect(fromLocalInput("")).toBeNull();
    expect(toLocalInput("garbage")).toBe("");
  });
});

describe("one-off day and time", () => {
  it("reads a typed time leniently", () => {
    expect(parseClock("9")).toEqual({ hour: 9, minute: 0 });
    expect(parseClock("9:30")).toEqual({ hour: 9, minute: 30 });
    expect(parseClock("09h30")).toEqual({ hour: 9, minute: 30 });
    expect(parseClock("930")).toEqual({ hour: 9, minute: 30 });
    expect(parseClock("2105")).toEqual({ hour: 21, minute: 5 });
    expect(parseClock("21.05")).toEqual({ hour: 21, minute: 5 });
  });

  it("refuses what is not a time", () => {
    expect(parseClock("")).toBeNull();
    expect(parseClock("25:00")).toBeNull();
    expect(parseClock("9:60")).toBeNull();
    expect(parseClock("noon")).toBeNull();
  });

  it("splits and joins in local time", () => {
    const iso = new Date(2026, 10, 9, 9, 30).toISOString();
    expect(splitLocal(iso)).toEqual({ day: "2026-11-09", clock: "09:30" });
    expect(joinLocal("2026-11-09", "9:30")).toBe(iso);
  });

  it("joins to nothing while either half is missing", () => {
    expect(joinLocal("", "9:30")).toBeNull();
    expect(joinLocal("2026-11-09", "")).toBeNull();
    expect(splitLocal(null)).toEqual({ day: "", clock: "" });
  });

  it("offers shortcuts in the future, soonest first", () => {
    const now = new Date(2026, 10, 8, 10, 15); // a Sunday morning
    const shortcuts = onceShortcuts(now);
    expect(shortcuts.map(([label]) => label)).toEqual(["In 1 hour", "Today 18:00", "Tomorrow 9:00"]);
    const times = shortcuts.map(([, iso]) => Date.parse(iso));
    expect(times.every((t) => t > now.getTime())).toBe(true);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("drops today's evening once it has passed, and keeps Monday apart from tomorrow", () => {
    const now = new Date(2026, 10, 11, 19, 0); // a Wednesday evening
    expect(onceShortcuts(now).map(([label]) => label)).toEqual([
      "In 1 hour",
      "Tomorrow 9:00",
      "Monday 9:00",
    ]);
  });
});
