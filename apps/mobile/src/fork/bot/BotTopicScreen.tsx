// fork: live Master Bot topic screen wrapping ThreadRouteScreen with a Bot-focused AppBar (no Git/Files/Terminal/Extract).
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";

import * as Dialog from "../../components/ui/Dialog";
import {
  AppBar,
  type AppBarAction,
  type AppBarMenu,
  type AppBarMenuItem,
} from "../../components/ui/AppBar";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useSelectWorkspaceTab } from "../../features/layout/workspace/useSelectWorkspaceTab";
import { ThreadRouteScreen } from "../../features/threads/ThreadRouteScreen";
import { useT } from "../../hooks/useT";
import { useIsBoardBotTabHidden } from "../board/boardStore";
import { useMobileBotTopics } from "./useBotTopics";

export type BotTopicRouteParams = {
  readonly environmentId: string;
  readonly threadId: string;
};

export function BotTopicScreen({ route }: StaticScreenProps<BotTopicRouteParams>) {
  const t = useT();
  const navigation = useNavigation();
  const { colors } = useControlTheme();
  const selectTab = useSelectWorkspaceTab();
  const boardTabHidden = useIsBoardBotTabHidden("board");
  const threadId = route.params.threadId as ThreadId;
  const environmentId = route.params.environmentId as EnvironmentId;

  const {
    canOperate,
    botDisplayName,
    activeTopics,
    hiddenAttentionCount,
    renameTopic,
    archiveTopic,
    deleteTopic,
  } = useMobileBotTopics({ loadArchived: false });

  const topicItem = activeTopics.find((item) => item.threadId === threadId) ?? null;

  const navigateAfterRemoval = (nextThreadId: ThreadId | null) => {
    if (nextThreadId !== null) {
      navigation.dispatch(
        StackActions.replace("BotTopic", {
          environmentId: String(environmentId),
          threadId: String(nextThreadId),
        }),
      );
    } else {
      navigation.goBack();
    }
  };

  return (
    <ThreadRouteScreen
      route={route}
      renderCustomHeader={({ thread, subtitle, statusAccent, activityMenu }) => {
        const title = thread?.title || topicItem?.title || t("Untitled topic");
        const actions: AppBarAction[] = [
          {
            accessibilityLabel: t("Topic history"),
            icon: "clock",
            tintColor: hiddenAttentionCount > 0 ? colors["--color-warning-foreground"] : undefined,
            onPress: () =>
              navigation.dispatch(
                StackActions.push("BotTopicHistory", { currentThreadId: String(threadId) }),
              ),
          },
        ];
        if (canOperate) {
          actions.push({
            accessibilityLabel: t("New topic"),
            icon: "plus",
            onPress: () => navigation.dispatch(StackActions.push("BotNewTopic")),
          });
        }

        const menuItems: AppBarMenuItem[] = [
          ...(activityMenu?.items ?? []),
          ...(canOperate
            ? [
                {
                  id: "bot-rename",
                  title: t("Rename topic"),
                  icon: "pencil" as const,
                  onPress: () => {
                    void Dialog.prompt({
                      title: t("Rename topic"),
                      confirmText: t("Save"),
                      initialValue: title,
                      onConfirm: (value) => {
                        void renameTopic(threadId, value, title);
                      },
                    });
                  },
                },
                ...(topicItem?.canArchive !== false
                  ? [
                      {
                        id: "bot-archive",
                        title: t("Archive topic"),
                        icon: "archivebox" as const,
                        onPress: () => {
                          if (!topicItem) return;
                          void archiveTopic(topicItem).then((next) => {
                            if (next !== undefined) navigateAfterRemoval(next);
                          });
                        },
                      },
                    ]
                  : []),
                {
                  id: "bot-delete",
                  title: t("Delete topic"),
                  icon: "trash" as const,
                  destructive: true,
                  onPress: () => {
                    if (!topicItem) return;
                    void Dialog.confirm({
                      title: t("Delete topic"),
                      message: title,
                      confirmText: t("Delete topic"),
                      destructive: true,
                      onConfirm: () => {
                        void deleteTopic(topicItem).then((next) => {
                          if (next !== undefined) navigateAfterRemoval(next);
                        });
                      },
                    });
                  },
                },
              ]
            : []),
          {
            id: "bot-schedules",
            title: t("Bot scheduled tasks"),
            icon: "clock",
            onPress: () => navigation.dispatch(StackActions.push("BotSchedules")),
          },
          {
            id: "bot-settings",
            title: t("Bot settings"),
            icon: "gearshape",
            onPress: () => navigation.dispatch(StackActions.push("SettingsBot")),
          },
          ...(!boardTabHidden
            ? [
                {
                  id: "bot-open-board",
                  title: t("Open Project Board"),
                  icon: "rectangle.3.group" as const,
                  onPress: () => {
                    selectTab("board");
                    navigation.dispatch(StackActions.popToTop());
                  },
                },
              ]
            : []),
        ];

        const menus: AppBarMenu[] = [
          { title: t("Topic actions"), icon: "ellipsis", items: menuItems },
        ];

        return (
          <AppBar
            title={title}
            subtitle={subtitle ?? botDisplayName}
            subtitleAccent={statusAccent}
            onBack={() => navigation.goBack()}
            actions={actions}
            menus={menus}
            hideBottomBorder
          />
        );
      }}
    />
  );
}
