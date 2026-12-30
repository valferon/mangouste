/**
 * The row under the message: what the session runs as, and the send button.
 *
 * Each choice is a quiet button naming what is picked, with the rest behind it.
 * They were strips of every option at once, eighteen buttons that wrapped onto
 * three lines in a narrow pane and made the message box the smallest thing in
 * its own corner.
 */

import type { MouseEvent } from "react";
import { EFFORT_LEVELS, type EffortLevel } from "../lib/effort";
import { FEEDBACK_LEVELS, type FeedbackLevel } from "../lib/feedback";
import { ChevronRightIcon, OverflowIcon, SendIcon } from "../lib/icons";
import { useMenu, type MenuEntry } from "../lib/menu";
import { PERMISSION_MODES, modeLabel, modeMeaning } from "../lib/permissionModes";

interface ModelChoice {
  alias: string;
  /** The exact model behind the alias, as far as is known. */
  detail: string;
}

/** A setting, and what the live process has of it. They differ until it is applied. */
interface Choice<T> {
  value: T;
  running: T;
  onPick: (value: T) => void;
}

interface ComposerBarProps {
  /** The turn is being worked on. */
  running: boolean;
  alive: boolean;
  statusLabel: string;
  costUsd: number | null;
  models: readonly ModelChoice[];
  model: Choice<string>;
  effort: Choice<EffortLevel>;
  permission: Choice<string>;
  level: FeedbackLevel;
  onLevel: (level: FeedbackLevel) => void;
  sessionId: string | null;
  onCopySessionId: () => void;
  canSend: boolean;
  onSend: () => void;
  onStop: () => void;
  onRestart: () => void;
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const effortLabel = (level: EffortLevel): string => (level === "xhigh" ? "Extra high" : sentence(level));

export function ComposerBar(props: ComposerBarProps) {
  const { running, alive, model, effort, permission } = props;
  const { openMenu, openId, closeMenu } = useMenu();

  const open = (id: string, items: MenuEntry[]) => (event: MouseEvent<HTMLButtonElement>) => {
    if (openId === id) {
      closeMenu();
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    openMenu({ items, x: box.left, y: box.bottom + 4, flipY: box.top - 4, ownerId: id });
  };

  const picker = (id: string, what: string, choice: Choice<string>, label: string, items: MenuEntry[]) => {
    const pending = choice.value !== choice.running;
    return (
      <button
        type="button"
        className="composer-pick"
        data-active={openId === id}
        data-pending={pending || undefined}
        data-value={choice.value}
        title={pending && alive ? `${what}. Not applied yet: the session has "${choice.running}".` : what}
        aria-haspopup="menu"
        onClick={open(id, [{ header: what }, ...items])}
      >
        {label}
        <ChevronRightIcon />
      </button>
    );
  };

  const overflow: MenuEntry[] = [
    { header: "Show of each turn" },
    ...FEEDBACK_LEVELS.map((option) => ({
      label: sentence(option),
      hint: option === "verbose" ? "tool output and subagents too" : "",
      checked: option === props.level,
      run: () => props.onLevel(option),
    })),
    "separator",
    { label: "Copy Session Id", disabled: props.sessionId === null, run: props.onCopySessionId },
    { label: "Restart Session", run: props.onRestart },
  ];

  return (
    <div className="composer-bar">
      {picker(
        "composer.model",
        "Model",
        model,
        model.value === "default" ? "Default model" : sentence(model.value),
        props.models.map(({ alias, detail }) => ({
          label: sentence(alias),
          hint: detail,
          checked: alias === model.value,
          run: () => model.onPick(alias),
        })),
      )}
      {picker(
        "composer.effort",
        "Thinking effort",
        effort as Choice<string>,
        effort.value === "default" ? "Default effort" : `${effortLabel(effort.value)} effort`,
        EFFORT_LEVELS.map((option) => ({
          label: effortLabel(option),
          checked: option === effort.value,
          run: () => effort.onPick(option),
        })),
      )}
      {picker(
        "composer.permission",
        "Permissions (Shift+Tab)",
        permission,
        modeLabel(permission.value),
        PERMISSION_MODES.map((mode) => ({
          label: modeLabel(mode),
          hint: modeMeaning(mode),
          checked: mode === permission.value,
          run: () => permission.onPick(mode),
        })),
      )}
      <span className="spacer" />
      <span className="composer-status">
        <span className="status-dot" data-status={running ? "active" : alive ? "finished" : "idle"} />
        {props.statusLabel}
        {props.costUsd !== null && (
          <span title={`$${props.costUsd.toFixed(4)} spent by this session`}>${props.costUsd.toFixed(2)}</span>
        )}
      </span>
      <button
        type="button"
        className="composer-more"
        title="More"
        aria-label="More session actions"
        aria-haspopup="menu"
        data-active={openId === "composer.more"}
        onClick={open("composer.more", overflow)}
      >
        <OverflowIcon />
      </button>
      {running ? (
        <button type="button" className="composer-send" data-stop="true" title="Stop (Escape)" onClick={props.onStop}>
          <span className="composer-stop" />
          Stop
        </button>
      ) : (
        <button
          type="button"
          className="composer-send"
          title="Send (Enter)"
          disabled={!props.canSend}
          onClick={props.onSend}
        >
          <SendIcon />
          Send
        </button>
      )}
    </div>
  );
}
