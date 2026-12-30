import { beforeEach, describe, expect, it, vi } from "vitest";

const globalListen = vi.fn(async (..._args: unknown[]) => () => {});
const windowListen = vi.fn(async (..._args: unknown[]) => () => {});

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => globalListen(...args),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: (...args: unknown[]) => windowListen(...args) }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn() }));

import * as ipc from "./ipc";

beforeEach(() => {
  globalListen.mockClear();
  windowListen.mockClear();
});

/**
 * Rust sends these to the window that owns the chat or the terminal. A global
 * `listen` registers for any target, so it is handed every other window's too:
 * each stream frame and terminal chunk was evaluated once per open window.
 */
describe("per-window events use the window listener", () => {
  const subscriptions: [string, (handler: () => void) => Promise<() => void>][] = [
    ["claude://message", ipc.onClaudeMessage],
    ["claude://stderr", ipc.onClaudeStderr],
    ["claude://debug", ipc.onClaudeDebug],
    ["claude://tool-activity", ipc.onClaudeToolActivity],
    ["claude://exit", ipc.onClaudeExit],
    ["pty://data", ipc.onPtyData],
    ["pty://exit", ipc.onPtyExit],
  ];

  it.each(subscriptions)("%s", async (event, subscribe) => {
    const handler = vi.fn();
    await subscribe(handler);
    expect(globalListen).not.toHaveBeenCalled();
    expect(windowListen).toHaveBeenCalledTimes(1);
    const [name, deliver] = windowListen.mock.calls[0] as [string, (e: unknown) => void];
    expect(name).toBe(event);
    deliver({ payload: { id: 1 } });
    expect(handler).toHaveBeenCalledWith({ id: 1 });
  });
});
