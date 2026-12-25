import { Keyboard } from "react-native";

import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabControls } from "./WorkspaceTabsContext";
import type { WorkspaceTab } from "./workspace-tabs-state";

/** Opens a workspace tab, Settings included, from a tab bar, rail, toolbar or command. */
export function useSelectWorkspaceTab(options?: { readonly toggleBoard?: boolean }) {
  // fork: explicit Board links always open it
  const controls = useWorkspaceTabControls();
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  return (tab: WorkspaceTab | "settings") => {
    Keyboard.dismiss();
    // fork: a second tap on Board restores the last detail even on a phone.
    if (
      tab === "board" &&
      options?.toggleBoard !== false &&
      !controls?.settingsOpen &&
      controls?.isTabActive("board")
    ) {
      openWorkspaceTab("threads", { restoreThread: true });
      controls.dispatch({ type: "select", tab: "threads" });
      return;
    }
    openWorkspaceTab(tab);
    if (tab !== "settings") controls?.dispatch({ type: "select", tab });
  };
}
