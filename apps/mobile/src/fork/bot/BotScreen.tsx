// fork: mobile Master Bot hub tab screen (topic list, search, quick new topic, archived topics, schedules & settings).
import type { BotTopicItem, BotTopicSearchRow } from "@t3tools/client-runtime/fork/board/botTopics";
import type { ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useRef, useState } from "react";
import { Keyboard, Platform, Pressable, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import {
  AppBar,
  type AppBarAction,
  type AppBarMenu,
  type AppBarMenuItem,
} from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Toolbar } from "../../components/ui/Toolbar";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { WorkspaceConnectionTitle } from "../../features/home/WorkspaceConnectionTitle";
import { SharedSlotTitle } from "../../features/layout/workspace/SharedSlotTitle";
import { useSelectWorkspaceTab } from "../../features/layout/workspace/useSelectWorkspaceTab";
import { useWorkspaceTabControls } from "../../features/layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../../features/settings/settings-navigation";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import {
  refreshForkBotState,
  useBoardNeedsYouCount,
  useBotScheduledTasks,
  useIsBoardBotTabHidden,
} from "../board/boardStore";
import { useMobileBotTopics } from "./useBotTopics";

function formatTopicTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 1) return "now";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.round(diffHr / 24)}d`;
}

function BotTopicRow(props: {
  readonly result: BotTopicSearchRow;
  readonly isActive: boolean;
  readonly separated: boolean;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly onOpen: () => void;
  readonly onRename: () => void;
  readonly onArchive: () => void;
  readonly onDelete: () => void;
}) {
  const t = useT();
  const { topic, contentMatch } = props.result;
  const title = topic.title || t("Untitled topic");

  return (
    <View
      className={cn(
        "flex-row items-center bg-grouped-card",
        props.separated && "border-t border-border-subtle",
      )}
    >
      <RowPressable
        accessibilityRole="button"
        disabled={props.busy}
        onPress={props.onOpen}
        className="min-w-0 flex-1 bg-grouped-card"
      >
        <ListRowLayout
          leading={
            topic.isWorking ? (
              <AppActivityIndicator size={13} colorClassName="accent-primary" />
            ) : topic.needsAttention ? (
              <View className="size-2.5 rounded-full bg-amber-400" />
            ) : props.isActive ? (
              <View className="size-2.5 rounded-full bg-primary" />
            ) : (
              <View className="size-2 rounded-full bg-foreground-muted/30" />
            )
          }
          label={title}
          description={contentMatch?.snippet}
          detail={formatTopicTime(topic.updatedAt)}
          disabled={props.busy}
        />
      </RowPressable>

      {props.canOperate ? (
        <View className="pr-3">
          <Menu
            actions={[
              { id: "rename", title: t("Rename topic") },
              ...(topic.canArchive ? [{ id: "archive", title: t("Archive topic") }] : []),
              { id: "delete", title: t("Delete topic"), attributes: { destructive: true } },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "rename") props.onRename();
              else if (nativeEvent.event === "archive") props.onArchive();
              else if (nativeEvent.event === "delete") props.onDelete();
            }}
          >
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={t("Topic actions")}
              className="size-8 items-center justify-center rounded-full active:bg-subtle"
            >
              <SymbolView name="ellipsis" size={16} tintColorClassName="accent-icon-muted" />
            </View>
          </Menu>
        </View>
      ) : null}
    </View>
  );
}

export function BotScreen() {
  const t = useT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { colors } = useControlTheme();
  const workspace = useWorkspaceTabControls();
  const selectTab = useSelectWorkspaceTab();
  const boardNeedsYouCount = useBoardNeedsYouCount();
  const boardTabHidden = useIsBoardBotTabHidden("board");

  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const searchInputRef = useRef<TextInputInstance>(null);

  const {
    masterEnvironmentId,
    masterEnv,
    environments,
    canOperate,
    bot,
    botDisplayName,
    archivedTopics,
    filteredActiveTopics,
    filteredArchivedTopics,
    activeThreadId,
    activeTopic,
    searchQuery,
    setSearchQuery,
    isSearching,
    isSearchPending,
    isLoadingArchived,
    busyThreadId,
    selectTopic,
    selectMasterHost,
    renameTopic,
    archiveTopic,
    restoreTopic,
    deleteTopic,
  } = useMobileBotTopics({ loadArchived: archivedExpanded });

  const { enabledCount: enabledSchedulesCount } = useBotScheduledTasks(
    masterEnvironmentId,
    bot?.projectId ?? null,
  );

  const openTopic = (threadId: ThreadId) => {
    if (masterEnvironmentId === null) return;
    Keyboard.dismiss();
    selectTopic(threadId);
    navigation.dispatch(
      StackActions.push("BotTopic", {
        environmentId: String(masterEnvironmentId),
        threadId: String(threadId),
      }),
    );
  };

  const openNewTopic = () => {
    Keyboard.dismiss();
    navigation.dispatch(StackActions.push("BotNewTopic"));
  };

  const openSchedules = () => {
    Keyboard.dismiss();
    navigation.dispatch(StackActions.push("BotSchedules"));
  };

  const openBotSettings = () => {
    Keyboard.dismiss();
    navigation.dispatch(StackActions.push("SettingsBot"));
  };

  const promptRename = (topic: BotTopicItem) => {
    void Dialog.prompt({
      title: t("Rename topic"),
      confirmText: t("Save"),
      initialValue: topic.title,
      onConfirm: (value) => {
        void renameTopic(topic.threadId, value, topic.title);
      },
    });
  };

  const confirmDelete = (topic: BotTopicItem) => {
    void Dialog.confirm({
      title: t("Delete topic"),
      message: topic.title || t("Untitled topic"),
      confirmText: t("Delete topic"),
      destructive: true,
      onConfirm: () => {
        void deleteTopic(topic);
      },
    });
  };

  const handleRefresh = () => {
    if (masterEnvironmentId === null) return;
    setRefreshing(true);
    refreshForkBotState(masterEnvironmentId);
    setTimeout(() => setRefreshing(false), 350);
  };

  const androidActions: AppBarAction[] = [];
  if (!boardTabHidden) {
    androidActions.push({
      accessibilityLabel: t("Open Project Board"),
      icon: "rectangle.3.group",
      tintColor: boardNeedsYouCount > 0 ? colors["--color-warning-foreground"] : undefined,
      onPress: () => selectTab("board"),
    });
  }
  if (canOperate) {
    androidActions.push({
      accessibilityLabel: t("New topic"),
      icon: "plus",
      onPress: openNewTopic,
    });
  }

  const overflowItems: AppBarMenuItem[] = [
    {
      id: "schedules",
      title: t("Bot scheduled tasks"),
      icon: "clock",
      onPress: openSchedules,
    },
    {
      id: "settings",
      title: t("Bot settings"),
      icon: "gearshape",
      onPress: openBotSettings,
    },
    ...(environments.length > 1
      ? [
          {
            id: "host",
            title: t("Master host"),
            icon: "desktopcomputer" as const,
            items: environments.map((env) => ({
              id: `host:${env.environmentId}`,
              title: env.label,
              selected: env.environmentId === masterEnvironmentId,
              onPress: () => selectMasterHost(env.environmentId),
            })),
          },
        ]
      : []),
  ];

  const androidMenus: AppBarMenu[] = [{ title: t("Bot"), icon: "ellipsis", items: overflowItems }];

  const bottomPadding = Math.max(workspace?.bottomClearance ?? 0, insets.bottom + 24);
  const showArchivedSection = archivedExpanded || isSearching;

  return (
    <View className="flex-1 bg-screen">
      {Platform.OS === "android" ? (
        <AppBar
          embedded
          title={botDisplayName}
          titleContent={
            <WorkspaceConnectionTitle
              brand={<SharedSlotTitle tab="bot" />}
              maxWidth={220}
              onPress={() => openSettings(navigation, "SettingsEnvironments")}
            />
          }
          actions={androidActions}
          menus={androidMenus}
        />
      ) : (
        <Toolbar placement="right">
          {!boardTabHidden ? (
            <Toolbar.Button
              identifier="bot-open-board"
              accessibilityLabel={t("Open Project Board")}
              icon="rectangle.3.group"
              tintColor={boardNeedsYouCount > 0 ? colors["--color-warning-foreground"] : undefined}
              onPress={() => selectTab("board")}
            />
          ) : null}
          {canOperate ? (
            <Toolbar.Button
              identifier="bot-new-topic"
              accessibilityLabel={t("New topic")}
              icon="plus"
              onPress={openNewTopic}
            />
          ) : null}
          <Toolbar.Menu identifier="bot-more" accessibilityLabel={t("Bot")} icon="ellipsis">
            <Toolbar.MenuAction icon="clock" onPress={openSchedules}>
              {t("Bot scheduled tasks")}
            </Toolbar.MenuAction>
            <Toolbar.MenuAction icon="gearshape" onPress={openBotSettings}>
              {t("Bot settings")}
            </Toolbar.MenuAction>
            {environments.length > 1 ? (
              <Toolbar.Menu inline title={t("Master host")}>
                {environments.map((env) => (
                  <Toolbar.MenuAction
                    key={env.environmentId}
                    isOn={env.environmentId === masterEnvironmentId}
                    onPress={() => selectMasterHost(env.environmentId)}
                  >
                    {env.label}
                  </Toolbar.MenuAction>
                ))}
              </Toolbar.Menu>
            ) : null}
          </Toolbar.Menu>
        </Toolbar>
      )}

      <ScreenContent>
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-4 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: bottomPadding }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        >
          {/* Bot summary card */}
          <View className="gap-3 rounded-2xl border border-border-subtle bg-grouped-card p-4">
            <View className="flex-row items-center gap-3">
              <View className="size-10 items-center justify-center rounded-full bg-primary/12">
                <SymbolView name="fork.bot" size={20} tintColorClassName="accent-primary" />
              </View>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-semibold text-base text-foreground" numberOfLines={1}>
                  {botDisplayName}
                </Text>
                <View className="flex-row items-center gap-1.5">
                  <View
                    className={cn(
                      "size-2 rounded-full",
                      masterEnv?.connected ? "bg-emerald-500" : "bg-foreground-muted/40",
                    )}
                  />
                  <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                    {masterEnv ? masterEnv.label : t("Host offline")}
                  </Text>
                </View>
              </View>
            </View>

            <Text className="text-xs leading-5 text-foreground-muted">
              {bot?.description?.trim() ||
                t(
                  "Bot coordinates requirements, board cards, scheduled check-ins, and dispatches execution threads to your hosts.",
                )}
            </Text>

            <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
              {canOperate && masterEnvironmentId !== null ? (
                <Button
                  size="compact"
                  tone="primary"
                  label={t("New topic")}
                  onPress={openNewTopic}
                />
              ) : null}
              {activeTopic !== null ? (
                <Button
                  size="compact"
                  label={activeTopic.title || t("Untitled topic")}
                  onPress={() => openTopic(activeTopic.threadId)}
                />
              ) : null}
              <Chip
                icon="clock"
                label={
                  enabledSchedulesCount > 0
                    ? `${t("Bot scheduled tasks")} (${enabledSchedulesCount})`
                    : t("Bot scheduled tasks")
                }
                onPress={openSchedules}
              />
            </View>
          </View>

          {masterEnvironmentId === null ? (
            <EmptyState
              variant="plain"
              title={t("Host offline")}
              detail={t("Could not load Bot settings")}
            />
          ) : (
            <>
              {/* Search topics */}
              <SearchField
                inputRef={searchInputRef}
                autoFocus={false}
                accessibilityLabel={t("Search topics…")}
                clearAccessibilityLabel={t("Clear search")}
                placeholder={t("Search topics…")}
                value={searchQuery}
                onChangeText={setSearchQuery}
              />

              {/* Active topics */}
              {filteredActiveTopics.length === 0 ? (
                <View className="gap-2">
                  <View className="flex-row items-center justify-between px-2">
                    <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                      {t("Topics")} (0)
                    </Text>
                    {isSearchPending ? (
                      <Text textRole="footnote" className="text-foreground-muted">
                        {t("Searching…")}
                      </Text>
                    ) : null}
                  </View>
                  <EmptyState
                    variant="plain"
                    title={isSearching ? t("No matching topics") : t("No topics yet")}
                    detail={isSearching ? "" : t("Start a conversation with Bot")}
                    action={
                      isSearching ? (
                        <Button
                          size="compact"
                          label={t("Clear search")}
                          onPress={() => setSearchQuery("")}
                        />
                      ) : canOperate ? (
                        <Button
                          size="compact"
                          tone="primary"
                          label={t("New topic")}
                          onPress={openNewTopic}
                        />
                      ) : undefined
                    }
                  />
                </View>
              ) : (
                <ListSection
                  title={`${t("Topics")} (${filteredActiveTopics.length})`}
                  trailing={
                    isSearchPending ? (
                      <Text textRole="footnote" className="px-2 text-foreground-muted">
                        {t("Searching…")}
                      </Text>
                    ) : undefined
                  }
                >
                  {filteredActiveTopics.map((result, index) => (
                    <BotTopicRow
                      key={result.topic.threadId}
                      result={result}
                      isActive={result.topic.threadId === activeThreadId}
                      separated={index > 0}
                      canOperate={canOperate}
                      busy={busyThreadId === result.topic.threadId}
                      onOpen={() => openTopic(result.topic.threadId)}
                      onRename={() => promptRename(result.topic)}
                      onArchive={() => void archiveTopic(result.topic)}
                      onDelete={() => confirmDelete(result.topic)}
                    />
                  ))}
                </ListSection>
              )}

              {/* Archived topics */}
              <View className="gap-2 pt-1">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setArchivedExpanded((prev) => !prev)}
                  className="flex-row items-center justify-between px-2 py-1 active:opacity-70"
                >
                  <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {t("Archived")}
                    {showArchivedSection ? ` (${filteredArchivedTopics.length})` : ""}
                  </Text>
                  <SymbolView
                    name={showArchivedSection ? "chevron.up" : "chevron.down"}
                    size={13}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>

                {showArchivedSection ? (
                  isLoadingArchived && archivedTopics.length === 0 ? (
                    <Text className="px-2 text-xs text-foreground-muted">
                      {t("Loading archived topics…")}
                    </Text>
                  ) : filteredArchivedTopics.length === 0 ? (
                    <Text className="px-2 text-xs text-foreground-muted">
                      {isSearching ? t("No matching topics") : t("No topics yet")}
                    </Text>
                  ) : (
                    <ListSection>
                      {filteredArchivedTopics.map((topic, index) => {
                        const busy = busyThreadId === topic.threadId;
                        return (
                          <View
                            key={topic.threadId}
                            className={cn(
                              "gap-2 bg-grouped-card px-4 py-3 opacity-85",
                              index > 0 && "border-t border-border-subtle",
                            )}
                          >
                            <View className="flex-row items-center justify-between gap-2">
                              <Text
                                className="min-w-0 flex-1 font-t3-medium text-sm text-foreground"
                                numberOfLines={1}
                              >
                                {topic.title || t("Untitled topic")}
                              </Text>
                              <Text className="shrink-0 text-2xs text-foreground-muted">
                                {formatTopicTime(topic.updatedAt)}
                              </Text>
                            </View>
                            {canOperate ? (
                              <View className="flex-row gap-2">
                                <Button
                                  size="compact"
                                  label={t("Restore topic")}
                                  disabled={busy}
                                  onPress={() => {
                                    void restoreTopic(topic).then((ok) => {
                                      if (ok) openTopic(topic.threadId);
                                    });
                                  }}
                                />
                                <Button
                                  size="compact"
                                  tone="danger"
                                  label={t("Delete topic")}
                                  disabled={busy}
                                  onPress={() => confirmDelete(topic)}
                                />
                              </View>
                            ) : null}
                          </View>
                        );
                      })}
                    </ListSection>
                  )
                ) : null}
              </View>
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
