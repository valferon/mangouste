import { fileGlyph } from "../lib/fileIcons";
import { DashboardIcon, HistoryIcon, SourceControlIcon } from "../lib/icons";
import { baseName } from "../lib/paths";
import type { Tab } from "../lib/tabs";

/** What a tab in the view row holds, at a glance. Sessions have their status dot. */
export function TabGlyph({ tab }: { tab: Tab }) {
  if (tab.kind === "chat") return null;
  if (tab.kind === "file") {
    const { Icon, tone } = fileGlyph(baseName(tab.path));
    return (
      <span className="tree-glyph tab-glyph" data-tone={tone}>
        <Icon />
      </span>
    );
  }
  const Icon = {
    diff: SourceControlIcon,
    changes: SourceControlIcon,
    history: HistoryIcon,
    dashboard: DashboardIcon,
  }[tab.kind];
  return (
    <span className="tree-glyph tab-glyph">
      <Icon />
    </span>
  );
}
