import { describe, expect, it } from "vitest";
import { cleanPrompts, type QuickPrompt } from "./quickPrompts";
import {
  countdown,
  filterPrompts,
  isOverdue,
  planByKind,
  planByRepo,
  scheduleHint,
  scheduleText,
  whenText,
  type PlanSection,
} from "./schedulePlan";

/** Local-time constructor, so the tests mean the same in every timezone. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
/** A Friday, just before one in the afternoon. */
const NOW = at(2026, 12, 25, 12, 50);

const prompts = (...entries: Array<Partial<QuickPrompt> & { id: string }>): QuickPrompt[] =>
  cleanPrompts(
    entries.map((entry) => ({ label: entry.id, text: `do ${entry.id}`, submit: true, newSession: true, ...entry })),
  );

const listed = (sections: readonly PlanSection[]) =>
  sections.map((section) => [section.label, section.rows.map((row) => row.prompt.id)]);

describe("planByKind", () => {
  it("lists each prompt once, under whether it repeats", () => {
    const sections = planByKind(
      prompts(
        { id: "tonight", schedule: "0 21 * * *" },
        { id: "half hourly", schedule: "*/30 * * * *" },
        { id: "monday", schedule: "0 9 * * 1" },
        { id: "new year", at: at(2027, 1, 1, 9).toISOString() },
        { id: "late", at: at(2026, 12, 25, 9).toISOString() },
        { id: "a button" },
      ),
      NOW,
    );
    expect(listed(sections)).toEqual([
      ["Recurring", ["half hourly", "monday", "tonight"]],
      ["One-off", ["late", "new year"]],
    ]);
  });

  it("keeps the order as the day goes by", () => {
    // By time of day and not by next run, or the list would turn over each time one ran.
    const list = prompts({ id: "nine", schedule: "0 9 * * *" }, { id: "three", schedule: "0 15 * * 1-5" });
    const order = (now: Date) => listed(planByKind(list, now));
    expect(order(at(2026, 12, 25, 8))).toEqual([["Recurring", ["nine", "three"]]]);
    expect(order(at(2026, 12, 25, 12))).toEqual([["Recurring", ["nine", "three"]]]);
  });

  it("orders one minute's prompts by name, and the paused ones last", () => {
    const [section] = planByKind(
      prompts(
        { id: "off", schedule: "0 7 * * *", paused: true },
        { id: "b", schedule: "0 21 * * *" },
        { id: "a", schedule: "0 21 * * *" },
      ),
      NOW,
    );
    expect(section.rows.map((row) => row.prompt.id)).toEqual(["a", "b", "off"]);
    expect(section.paused).toBe(1);
  });

  it("leaves out a heading with nothing under it", () => {
    expect(listed(planByKind(prompts({ id: "a", schedule: "@daily" }), NOW))).toEqual([["Recurring", ["a"]]]);
    expect(planByKind([], NOW)).toEqual([]);
  });
});

describe("planByRepo", () => {
  const list = prompts(
    { id: "late", schedule: "0 21 * * *", project: "/w/zeta" },
    { id: "off", schedule: "0 9 * * *", project: "/w/zeta", paused: true },
    { id: "soon", schedule: "0 13 * * *", project: "/w/zeta" },
    { id: "once", at: at(2026, 12, 25, 13).toISOString(), project: "/w/zeta" },
    { id: "anywhere", schedule: "0 9 * * *" },
    { id: "other", schedule: "0 9 * * *", project: "/w/alpha" },
  );

  it("lists each repo by name, the active repo's last, and paused rows last in each", () => {
    const sections = planByRepo(list, NOW);
    expect(listed(sections)).toEqual([
      ["alpha", ["other"]],
      ["zeta", ["soon", "late", "once", "off"]],
      ["Active repo", ["anywhere"]],
    ]);
    expect(sections.map((section) => [section.project, section.paused])).toEqual([
      ["/w/alpha", 0],
      ["/w/zeta", 1],
      [null, 0],
    ]);
  });

  it("keeps two repos of one name apart", () => {
    const sections = planByRepo(
      prompts(
        { id: "a", schedule: "0 9 * * *", project: "/w/api" },
        { id: "b", schedule: "0 9 * * *", project: "/x/api" },
      ),
      NOW,
    );
    expect(new Set(sections.map((section) => section.key)).size).toBe(2);
  });
});

describe("scheduleHint", () => {
  const hint = (...entries: Array<Partial<QuickPrompt> & { id: string }>) => scheduleHint(prompts(...entries), NOW);

  it("says what is next, or why nothing is", () => {
    expect(hint({ id: "a", schedule: "0 15 * * *" }, { id: "b", schedule: "0 21 * * *" })).toBe("next in 2h 10m");
    expect(hint({ id: "a", at: at(2026, 12, 25, 9).toISOString() }, { id: "b", schedule: "0 15 * * *" })).toBe("1 due now");
    expect(hint({ id: "a", schedule: "0 15 * * *", paused: true })).toBe("all paused");
    expect(hint({ id: "a", schedule: "0 0 30 2 *" })).toBe("nothing to come");
    expect(hint({ id: "a button" })).toBe("");
  });
});

describe("isOverdue", () => {
  it("is a one-off whose time went by, and never a repeat", () => {
    const [past, coming, cron] = prompts(
      { id: "past", at: at(2026, 12, 25, 9).toISOString() },
      { id: "coming", at: at(2026, 12, 25, 21).toISOString() },
      { id: "cron", schedule: "0 9 * * *" },
    );
    expect([past, coming, cron].map((prompt) => isOverdue(prompt, NOW))).toEqual([true, false, false]);
  });
});

describe("countdown", () => {
  it("says it in the two units that matter", () => {
    const after = (minutes: number) => countdown(new Date(NOW.getTime() + minutes * 60_000), NOW);
    expect(after(0)).toBe("now");
    expect(after(-5)).toBe("now");
    expect(after(0.5)).toBe("in 1m");
    expect(after(12)).toBe("in 12m");
    expect(after(120)).toBe("in 2h");
    expect(after(135)).toBe("in 2h 15m");
    expect(after(60 * 27)).toBe("in 1d 3h");
    // Half a minute short of a day rounds up to one, in both units.
    expect(after(60 * 24 - 0.5)).toBe("in 1d");
    expect(after(60 * 24 * 11)).toBe("in 11d");
  });
});

describe("scheduleText", () => {
  const text = (entry: Partial<QuickPrompt>) => scheduleText(prompts({ id: "a", ...entry })[0], NOW);

  it("says a repeat in words, whether or not it is running", () => {
    expect(text({ schedule: "0 9 * * 1-5" })).toBe("Weekdays 09:00");
    expect(text({ schedule: "30 8 * * 1,4", paused: true })).toBe("Mon, Thu 08:30");
  });

  it("says a one-off's date and time, today's too", () => {
    expect(text({ at: at(2026, 12, 25, 21).toISOString() })).toBe("25 Dec 21:00");
    expect(text({ at: at(2027, 1, 5, 9, 30).toISOString() })).toBe("5 Jan 09:30");
  });

  it("gives the year once the date alone would be read as a nearer one", () => {
    expect(text({ at: at(2028, 1, 5, 9).toISOString() })).toBe("5 Jan 2028 09:00");
  });

  it("says when a one-off's time has gone by, since resuming it runs it at once", () => {
    expect(text({ at: at(2026, 12, 24, 9).toISOString(), paused: true })).toBe("was due 24 Dec 09:00");
  });
});

describe("whenText", () => {
  const when = (entry: Partial<QuickPrompt>) => {
    const [{ rows }] = planByKind(prompts({ id: "a", ...entry }), NOW);
    return whenText(rows[0], NOW);
  };

  it("gives a repeat's cron and its next run", () => {
    expect(when({ schedule: "30 8 * * 1,4" })).toBe("Mon, Thu 08:30 (30 8 * * 1,4), next Mon 08:30");
    expect(when({ schedule: "0 9 * * *", paused: true })).toBe("Daily 09:00 (0 9 * * *)");
    // Nothing to put in brackets when the words are the cron.
    expect(when({ schedule: "3,17,41 2,5,11,19 * * *", paused: true })).toBe("3,17,41 2,5,11,19 * * *");
    expect(when({ schedule: "0 0 30 2 *" })).toBe("30 Feb 00:00 (0 0 30 2 *), never: no date matches");
  });

  it("always gives a one-off's time, paused or late", () => {
    expect(when({ at: at(2027, 1, 5, 9).toISOString() })).toBe("Once, 5 Jan 09:00");
    expect(when({ at: at(2027, 1, 5, 9).toISOString(), paused: true })).toBe("Once, 5 Jan 09:00");
    // Not "next 24 Dec", which would be a year from now.
    expect(when({ at: at(2026, 12, 24, 9).toISOString() })).toBe("Once, was due 24 Dec 09:00");
    expect(when({ at: at(2026, 12, 24, 9).toISOString(), paused: true })).toBe("Once, was due 24 Dec 09:00");
  });
});

describe("filterPrompts", () => {
  const list = prompts(
    { id: "vuln patrol", schedule: "0 11 * * *", project: "/w/security-console" },
    { id: "daily digest", schedule: "0 9 * * 1-5", project: "/w/notes", text: "summarise the vuln news" },
  );

  it("wants every word, from the label, the text, the repo or the schedule", () => {
    const ids = (query: string) => filterPrompts(list, query, NOW).map((prompt) => prompt.id);
    expect(ids("")).toHaveLength(2);
    expect(ids("VULN")).toHaveLength(2);
    expect(ids("vuln security")).toEqual(["vuln patrol"]);
    expect(ids("weekdays")).toEqual(["daily digest"]);
    expect(ids("0 11")).toEqual(["vuln patrol"]);
    expect(ids("nothing here")).toEqual([]);
  });

  it("finds a follow-up, and a one-off by its date", () => {
    const [later] = prompts({ id: "check back", at: at(2026, 12, 25, 21).toISOString(), session: "s1" });
    expect(filterPrompts([...list, later], "follow-up", NOW)).toEqual([later]);
    expect(filterPrompts([...list, later], "25 dec", NOW)).toEqual([later]);
  });
});
