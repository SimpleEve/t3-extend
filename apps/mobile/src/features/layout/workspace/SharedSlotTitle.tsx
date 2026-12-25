import { msg, useGT, useMessages } from "gt-react-native";
import { Platform, Pressable, View } from "react-native";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { mobilePreferencesAtom } from "../../../state/preferences";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Menu } from "../../../components/ui/Menu";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { useT } from "../../../hooks/useT"; // fork: board and bot titles
import { isBoardBotSlotTab, isSharedSlotTab, type AnySharedSlotTab } from "./navigation-tab-order";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";

const TITLES = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "screen title, list of issues" })`Issues`,
} as const;

/** The header title of a shared tab slot: names the active view and switches between its pair. */
export function SharedSlotTitle(props: { readonly tab: AnySharedSlotTab }) {
  const gt = useGT();
  const messages = useMessages();
  const t = useT(); // fork: board and bot titles
  const selectTab = useSelectWorkspaceTab();
  const { scale } = useAndroidControlSizing();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const hidden = AsyncResult.isSuccess(preferences)
    ? (preferences.value.hiddenNavigationTabs ?? [])
    : [];
  const isBoardBot = isBoardBotSlotTab(props.tab);
  const activeTitle = isBoardBot
    ? props.tab === "bot"
      ? t("Bot")
      : t("Project board")
    : messages(TITLES[props.tab]);
  const siblingTab = isBoardBot
    ? props.tab === "bot"
      ? "board"
      : "bot"
    : props.tab === "issues"
      ? "pullRequests"
      : "issues";
  const entries: ReadonlyArray<readonly [AnySharedSlotTab, string]> = isBoardBot
    ? [
        ["board", t("Project board")],
        ["bot", t("Bot")],
      ]
    : [
        ["pullRequests", messages(TITLES.pullRequests)],
        ["issues", messages(TITLES.issues)],
      ];
  const title = (
    <Text
      allowFontScaling={Platform.OS === "ios"}
      maxFontSizeMultiplier={1.4}
      numberOfLines={1}
      className="font-t3-bold text-foreground"
      style={{ fontSize: 20 * scale, letterSpacing: -0.4 * scale }}
    >
      {activeTitle}
    </Text>
  );
  if (hidden.includes(siblingTab)) return title;
  return (
    <View style={{ alignSelf: "flex-start" }}>
      <Menu
        actions={entries
          .filter(([id]) => !hidden.includes(id))
          .map(([id, label]) => ({
            id,
            title: label,
            state: id === props.tab ? ("on" as const) : ("off" as const),
          }))}
        onPressAction={({ nativeEvent }) => {
          const id = nativeEvent.event;
          if ((isSharedSlotTab(id) || isBoardBotSlotTab(id)) && id !== props.tab) selectTab(id);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${{ list: activeTitle }}, switch list`}
          hitSlop={8}
          className="flex-row items-center gap-1.5 self-start"
        >
          {title}
          <SymbolView
            name="chevron.down"
            size={Math.round(12 * scale)}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
            weight="semibold"
          />
        </Pressable>
      </Menu>
    </View>
  );
}
