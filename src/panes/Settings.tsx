import { useEffect, useRef, useState } from "react";
import { PERMISSION_MODES, modeLabel, modeMeaning } from "../lib/permissionModes";
import type { SessionSurface } from "../lib/sessionSurface";
import { SYSTEM, themesOfKind, type Theme } from "../lib/theme";
import { committedRoot } from "../lib/workspaceRoot";
import { AccountsPanel } from "./AccountsPanel";
import { PluginsPanel } from "./PluginsPanel";
import { Setting, SwitchSetting } from "./SettingsControls";
import { Sheet } from "./Sheet";

export type SettingsSection =
  | "general"
  | "sessions"
  | "notifications"
  | "updates"
  | "accounts"
  | "plugins";

const SECTIONS: readonly { id: SettingsSection; label: string }[] = [
  { id: "general", label: "General" },
  { id: "sessions", label: "Sessions" },
  { id: "notifications", label: "Notifications" },
  { id: "updates", label: "Git and updates" },
  { id: "accounts", label: "Accounts" },
  { id: "plugins", label: "Plugins" },
];

interface SettingsProps {
  theme: Theme;
  onTheme: (theme: Theme) => void;
  sessionSurface: SessionSurface;
  onSessionSurface: (surface: SessionSurface) => void;
  permissionMode: string;
  onPermissionMode: (mode: string) => void;
  restoreTabs: boolean;
  onRestoreTabs: (on: boolean) => void;
  upstreamWatch: boolean;
  onUpstreamWatch: (on: boolean) => void;
  updateCheck: boolean;
  onUpdateCheck: (on: boolean) => void;
  alertNeedsYou: boolean;
  onAlertNeedsYou: (on: boolean) => void;
  alertTurnDone: boolean;
  onAlertTurnDone: (on: boolean) => void;
  wordWrap: boolean;
  onWordWrap: (on: boolean) => void;
  blame: boolean;
  onBlame: (on: boolean) => void;
  workspaceRoot: string;
  onWorkspaceRoot: (root: string) => void;
  /** The repo in front, for the Plugins panel's project and local scopes. */
  repoPath: string | null;
  /** The section to open on; the Usage header's "Manage Accounts…" asks for one. */
  initialSection?: SettingsSection;
  onClose: () => void;
}

/**
 * The workspace root, edited as a draft: each commit is saved and scanned, so
 * it is one commit per path and not one per key.
 *
 * Committed on Enter, on blur, and when the field goes away. The last covers
 * the ways of closing the dialog that never blur it: the scrim, and its chord.
 */
function WorkspaceRootField({
  id,
  root,
  onCommit,
}: {
  id: string;
  root: string;
  onCommit: (root: string) => void;
}) {
  /** Null while nothing is being typed, so a root set elsewhere shows through. */
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const next = draft === null ? null : committedRoot(draft, root);
    setDraft(null);
    if (next !== null) onCommit(next);
  };
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  useEffect(() => () => commitRef.current(), []);
  return (
    <input
      id={id}
      className="setting-input"
      value={draft ?? root}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && commit()}
      spellCheck={false}
    />
  );
}

function GeneralSection(props: SettingsProps) {
  const themes = (kind: "dark" | "light") =>
    themesOfKind(kind).map((option) => (
      <option key={option.id} value={option.id}>
        {option.label}
      </option>
    ));
  return (
    <>
      <Setting title="Color theme" what="Follow desktop switches with your desktop's light or dark preference.">
        {(id) => (
          <select id={id} value={props.theme} onChange={(event) => props.onTheme(event.target.value)}>
            <option value={SYSTEM}>Follow desktop</option>
            <optgroup label="Dark">{themes("dark")}</optgroup>
            <optgroup label="Light">{themes("light")}</optgroup>
          </select>
        )}
      </Setting>
      <Setting title="Workspace root" what="Scanned for git repos, which Ctrl+P then offers.">
        {(id) => <WorkspaceRootField id={id} root={props.workspaceRoot} onCommit={props.onWorkspaceRoot} />}
      </Setting>
      <SwitchSetting
        title="Wrap long lines"
        what="In the file editor. Alt+Z switches it too."
        on={props.wordWrap}
        onChange={props.onWordWrap}
      />
      <SwitchSetting
        title="Git blame"
        what="A column beside the code with who last changed each line, and when."
        on={props.blame}
        onChange={props.onBlame}
      />
    </>
  );
}

function SessionsSection(props: SettingsProps) {
  return (
    <>
      <Setting
        title="Sessions run in"
        what={
          <>
            Terminal puts <code>claude</code> itself in the tab, with its own prompts, commands and status line.
            Applies to the next session opened.
          </>
        }
      >
        {(id) => (
          <div className="segmented" id={id} role="group">
            {(["chat", "terminal"] as const).map((surface) => (
              <button
                key={surface}
                data-active={props.sessionSurface === surface}
                onClick={() => props.onSessionSurface(surface)}
              >
                {surface === "chat" ? "App chat" : "Terminal"}
              </button>
            ))}
          </div>
        )}
      </Setting>
      <Setting
        title="Default permission mode"
        what={`New app chat sessions start in it. ${modeLabel(props.permissionMode)}: ${modeMeaning(props.permissionMode)}.`}
      >
        {(id) => (
          <select id={id} value={props.permissionMode} onChange={(event) => props.onPermissionMode(event.target.value)}>
            {PERMISSION_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {modeLabel(mode)}
              </option>
            ))}
          </select>
        )}
      </Setting>
      <SwitchSetting
        title="Restore sessions on startup"
        what="As tabs. None of them starts until you open it."
        on={props.restoreTabs}
        onChange={props.onRestoreTabs}
      />
    </>
  );
}

function NotificationsSection(props: SettingsProps) {
  return (
    <>
      <SwitchSetting
        title="When a session needs you"
        what="It asked a question, or was cut off mid-turn. Not for the session you are looking at."
        on={props.alertNeedsYou}
        onChange={props.onAlertNeedsYou}
      />
      <SwitchSetting
        title="When a turn finishes"
        what="Every one of them. With several sessions running that is often."
        on={props.alertTurnDone}
        onChange={props.onAlertTurnDone}
      />
      <p className="setting-note">
        The same changes can run commands of your own, from <code>~/.config/mangouste/hooks.json</code>. The README
        has the format.
      </p>
    </>
  );
}

function UpdatesSection(props: SettingsProps) {
  return (
    <>
      <SwitchSetting
        title="Check for upstream changes"
        what={
          <>
            Runs <code>git fetch --all --prune</code> when a repo is opened and every five minutes. Your branches and
            files are untouched; it offers to pull when there is something new.
          </>
        }
        on={props.upstreamWatch}
        onChange={props.onUpstreamWatch}
      />
      <SwitchSetting
        title="Check for new versions of mangouste"
        what="Asks GitHub for the latest release every six hours, and sends nothing about you. It never installs by itself."
        on={props.updateCheck}
        onChange={props.onUpdateCheck}
      />
    </>
  );
}

export function Settings(props: SettingsProps) {
  const [section, setSection] = useState<SettingsSection>(props.initialSection ?? "general");
  return (
    <Sheet title="Settings" className="settings-sheet" onClose={props.onClose}>
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map(({ id, label }) => (
            <button key={id} type="button" data-active={section === id} onClick={() => setSection(id)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="settings-page" data-section={section}>
          {section === "general" && <GeneralSection {...props} />}
          {section === "sessions" && <SessionsSection {...props} />}
          {section === "notifications" && <NotificationsSection {...props} />}
          {section === "updates" && <UpdatesSection {...props} />}
          {section === "accounts" && <AccountsPanel />}
          {section === "plugins" && <PluginsPanel cwd={props.repoPath} />}
        </div>
      </div>
    </Sheet>
  );
}
