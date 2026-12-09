import { msg, type Msg } from "gt-react-native";
import { Platform } from "react-native";

import { NAVIGATION_TAB_LABELS, type NavigationTab } from "./navigation-tab-order";

/** The words a native tab bar shows; native bars take finished strings, so callers translate them. */
export const WORKSPACE_TAB_LABELS: Readonly<Record<NavigationTab | "settings", string | Msg>> = {
  ...NAVIGATION_TAB_LABELS,
  settings: msg({ context: "navigation tab" })`Settings`,
  ...(Platform.OS === "ios"
    ? {
        threads: msg({ context: "navigation tab, list of chat threads" })`Chats`,
        pullRequests: msg({ context: "navigation tab, pull requests" })`PRs`,
      }
    : {}),
};
