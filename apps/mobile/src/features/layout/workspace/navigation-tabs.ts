import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  effectiveHiddenNavigationTabs,
  enabledNavigationTabs,
  type NavigationTab,
} from "./navigation-tab-order";
import type { AppSymbolName } from "../../../components/ui/AppSymbol";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { PullRequestGlyph } from "../../pull-requests/pullRequestGlyphs";
import { useWorkspaceTabsSelector } from "./WorkspaceTabsContext";
import { resolveWorkspaceTabOrder } from "./workspace-tabs-state";

export { WORKSPACE_TAB_LABELS } from "./workspace-tab-labels";

export const NAVIGATION_TAB_ICONS = {
  threads: "text.bubble",
  pullRequests: PullRequestGlyph.pullRequest,
  issues: "git.issue",
  board: "rectangle.3.group", // fork: board tab
  bot: "fork.bot", // fork: desktop BotIcon parity
  workflows: "point.3.connected.trianglepath.dotted",
  usage: "chart.bar.xaxis",
} as const satisfies Readonly<Record<NavigationTab, AppSymbolName>>;

export function useNavigationTabOrder() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences)
    ? preferences.value.navigationTabOrder
    : undefined;
  return resolveWorkspaceTabOrder(saved);
}

export function useHiddenNavigationTabs() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const selected = useWorkspaceTabsSelector((state) => state.selectedTab) ?? "threads";
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  return effectiveHiddenNavigationTabs(
    saved?.hiddenNavigationTabs,
    selected,
    saved?.sharedSlotTab,
    saved?.boardBotSlotTab, // fork: board and bot shared slot
  );
}

export function useEnabledNavigationTabs() {
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  return enabledNavigationTabs(order, hidden);
}
