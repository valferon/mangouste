import { describe, expect, it, vi } from "vitest";
import { isAction, tidy, type MenuAction, type MenuEntry } from "../lib/menuModel";
import { cleanPrompts, type QuickPrompt } from "../lib/quickPrompts";
import { buttonMenu } from "./promptMenu";
import { timedMenu, type TimedActions } from "./scheduleMenu";

const NOW = new Date(2026, 11, 25, 12, 0);
const prompts = (...entries: Array<Partial<QuickPrompt> & { id: string }>): QuickPrompt[] =>
  cleanPrompts(entries.map((entry) => ({ label: entry.id, text: entry.id, submit: false, newSession: false, ...entry })));
const labels = (menu: MenuEntry[]): string[] => tidy(menu).flatMap((entry) => (isAction(entry) ? [entry.label] : []));
const item = (menu: MenuEntry[], label: string): MenuAction => {
  const found = menu.find((entry) => isAction(entry) && entry.label === label);
  if (!isAction(found as MenuEntry)) throw new Error(`no ${label}`);
  return found as MenuAction;
};

describe("buttonMenu", () => {
  const actions = { onRun: vi.fn(), onEdit: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn() };
  const list = prompts({ id: "a" }, { id: "b" });

  it("flips send on click on the prompt as it is now, not as the menu opened over it", () => {
    let store = list;
    const menu = buttonMenu(list[0], list, (edit) => (store = edit(store)), false, actions);
    store = store.map((prompt) => (prompt.id === "a" ? { ...prompt, text: "reworded" } : prompt));
    item(menu, "Send on Click").run?.();
    expect(store[0]).toMatchObject({ text: "reworded", submit: true });
  });

  it("offers no move that would show nothing", () => {
    const moves = (filtering: boolean) => {
      const menu = buttonMenu(list[0], list, () => {}, filtering, actions);
      return [item(menu, "Move Up").disabled, item(menu, "Move Down").disabled];
    };
    expect(moves(false)).toEqual([true, false]);
    expect(moves(true)).toEqual([true, true]);
  });
});

describe("timedMenu", () => {
  const actions = {} as TimedActions;
  const past = new Date(2026, 11, 25, 9).toISOString();

  it("says when resuming means running at once", () => {
    const [late, daily] = prompts(
      { id: "late", at: past, paused: true, newSession: true, submit: true },
      { id: "daily", schedule: "0 9 * * *", paused: true, newSession: true, submit: true },
    );
    expect(labels(timedMenu(late, null, NOW, actions))).toContain("Resume (Runs at Once)");
    expect(labels(timedMenu(daily, null, NOW, actions))).toContain("Resume");
  });

  it("offers the last run only when its session is known", () => {
    const [daily] = prompts({ id: "daily", schedule: "0 9 * * *", newSession: true, submit: true });
    expect(labels(timedMenu(daily, null, NOW, actions))).not.toContain("Open Last Run");
    expect(labels(timedMenu(daily, "s1", NOW, actions))).toContain("Open Last Run");
  });
});
