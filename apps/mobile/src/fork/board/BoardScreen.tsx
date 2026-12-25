// fork: mobile four-swimlane project board tab screen (4-lane switcher, filter chips, quick capture, card actions).
import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import {
  applyBoardLaneOrder,
  BOARD_UNGROUPED_THREAD_GROUP_ID,
  captureBoardLaneOrder,
  EMPTY_BOARD_LANE_ORDER,
  reconcileBoardLaneOrder,
  sameBoardLaneOrder,
  type BoardCard,
  type BoardDoneWindow,
  type BoardLaneId,
  type BoardLaneOrderSnapshot,
} from "@t3tools/client-runtime/fork/board/boardProjection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ForkBoardActiveStage, ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useRef, useState } from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  type TextInputInstance,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Toolbar } from "../../components/ui/Toolbar";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { WorkspaceConnectionTitle } from "../../features/home/WorkspaceConnectionTitle";
import { SharedSlotTitle } from "../../features/layout/workspace/SharedSlotTitle";
import { useSelectWorkspaceDetail } from "../../features/layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../../features/layout/workspace/useSelectWorkspaceTab";
import { useWorkspaceTabControls } from "../../features/layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../../features/settings/settings-navigation";
import { useT } from "../../hooks/useT";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { BoardCardRow } from "./BoardCardRow";
import { useOpenBoardTaskChat } from "./boardDraftLinkStore";
import {
  forkBoardCommands,
  mobileBoardFiltersAtom,
  refreshForkBoardSnapshot,
  setMobileBoardFilters,
  useBoardPreferences,
  useBotAttentionStatus,
  useIsBoardBotTabHidden,
  useProjectedBoard,
} from "./boardStore";
import { BOARD_LANES, boardLaneLabel } from "./boardTaskMeta";

const ALL_VALUE = "__all__";
const BOT_ICON = require("../../../assets/icons/bot.png");

function alertCommandFailure(
  title: string,
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  Dialog.alert(title, failure instanceof Error ? failure.message : String(failure));
}

export function BoardScreen() {
  const t = useT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { colors } = useControlTheme();
  const workspace = useWorkspaceTabControls();
  const selectTab = useSelectWorkspaceTab();
  const selectDetail = useSelectWorkspaceDetail();
  const { openTaskChat } = useOpenBoardTaskChat();
  const botAttention = useBotAttentionStatus();
  const botTabHidden = useIsBoardBotTabHidden("bot");

  const {
    masterEnvironmentId,
    loading,
    environments,
    projects,
    projection,
    threadGroupsEnabled,
    effectiveThreadGroupId,
    canOperate,
  } = useProjectedBoard();

  const filters = useAtomValue(mobileBoardFiltersAtom);
  const {
    includeOrdinaryThreads,
    doneWindow,
    activeLane,
    setIncludeOrdinaryThreads,
    setDoneWindow,
    setActiveLane,
  } = useBoardPreferences();

  const [refreshing, setRefreshing] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<TextInputInstance>(null);

  const moveStage = useAtomCommand(forkBoardCommands.moveStage, { reportFailure: false });
  const setManualNeedsYou = useAtomCommand(forkBoardCommands.setManualNeedsYou, {
    reportFailure: false,
  });
  const promoteThread = useAtomCommand(forkBoardCommands.promoteThread, { reportFailure: false });
  const retryEnrichment = useAtomCommand(forkBoardCommands.retryEnrichment, {
    reportFailure: false,
  });
  const archiveTask = useAtomCommand(forkBoardCommands.archiveTask, { reportFailure: false });
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });

  // Stabilize card positions while viewing so active turns don't jump under the user's finger.
  const orderResetKey = [
    masterEnvironmentId ?? "",
    loading ? "loading" : "ready",
    filters.projectKey ?? "",
    filters.filterEnvironmentId ?? "",
    effectiveThreadGroupId ?? "",
    includeOrdinaryThreads ? "all" : "tasks",
    doneWindow,
    filters.query.trim(),
  ].join("\u0000");

  const [stableOrderState, setStableOrderState] = useState<{
    readonly resetKey: string;
    readonly laneOrder: BoardLaneOrderSnapshot;
  }>(() => ({
    resetKey: orderResetKey,
    laneOrder: captureBoardLaneOrder(projection.lanes),
  }));

  const baseOrder =
    stableOrderState.resetKey === orderResetKey
      ? stableOrderState.laneOrder
      : EMPTY_BOARD_LANE_ORDER;
  const nextOrder = reconcileBoardLaneOrder(baseOrder, projection.lanes);
  if (
    stableOrderState.resetKey !== orderResetKey ||
    !sameBoardLaneOrder(stableOrderState.laneOrder, nextOrder)
  ) {
    setStableOrderState({ resetKey: orderResetKey, laneOrder: nextOrder });
  }

  const stableLanes = applyBoardLaneOrder(projection.lanes, nextOrder);
  const currentCards = stableLanes[activeLane];

  const handleRefresh = () => {
    if (masterEnvironmentId === null) return;
    setRefreshing(true);
    refreshForkBoardSnapshot(masterEnvironmentId);
    setTimeout(() => setRefreshing(false), 350);
  };

  const openQuickCapture = () => {
    Keyboard.dismiss();
    navigation.dispatch(
      StackActions.push("BoardQuickCapture", {
        projectKey: filters.projectKey,
        environmentId: filters.filterEnvironmentId,
      }),
    );
  };

  const openCreateTask = () => {
    Keyboard.dismiss();
    navigation.dispatch(
      StackActions.push("BoardCreateTask", {
        defaultStage: activeLane === "doing" || activeLane === "done" ? activeLane : "todo",
      }),
    );
  };

  const openArchive = () => {
    Keyboard.dismiss();
    navigation.dispatch(StackActions.push("BoardArchive"));
  };

  const openIntakeSettings = () => {
    Keyboard.dismiss();
    navigation.dispatch(StackActions.push("BoardIntakeSettings"));
  };

  const handleOpenCard = (card: BoardCard) => {
    Keyboard.dismiss();
    navigation.dispatch(
      StackActions.push("BoardTaskDetail", {
        cardKey: card.key,
        ...(card.kind === "ordinary" && card.ordinaryThread
          ? {
              ordinaryEnvironmentId: String(card.ordinaryThread.environmentId),
              ordinaryThreadId: String(card.ordinaryThread.id),
            }
          : {}),
      }),
    );
  };

  const handleJumpToThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(threadId) },
    });
  };

  const handleMoveLane = async (card: BoardCard, targetLane: BoardLaneId) => {
    if (card.kind !== "task" || !card.task || masterEnvironmentId === null || !canOperate) return;
    if (targetLane === "review") {
      const result = await setManualNeedsYou({
        environmentId: masterEnvironmentId,
        input: { taskId: card.task.id, manualNeedsYou: true },
      });
      alertCommandFailure(t("Flag for review"), result);
      return;
    }
    if (card.task.manualNeedsYou) {
      await setManualNeedsYou({
        environmentId: masterEnvironmentId,
        input: { taskId: card.task.id, manualNeedsYou: false },
      });
    }
    const result = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: card.task.id, stage: targetLane as ForkBoardActiveStage },
    });
    alertCommandFailure(t("Stage"), result);
  };

  const handleConfirmDone = async (card: BoardCard) => {
    if (card.kind !== "task" || !card.task || masterEnvironmentId === null || !canOperate) return;
    const result = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: card.task.id, stage: "done" },
    });
    alertCommandFailure(t("Confirm done"), result);
  };

  const handleStartChat = (card: BoardCard) => {
    if (card.kind !== "task" || !card.task || masterEnvironmentId === null) return;
    const outcome = openTaskChat({ task: card.task, masterEnvironmentId });
    if (!outcome.opened) {
      handleOpenCard(card);
      Dialog.alert(t("Start chat"), t("Select a project first to start a chat"));
    }
  };

  const handlePromoteOrdinary = async (card: BoardCard) => {
    if (
      card.kind !== "ordinary" ||
      !card.ordinaryThread ||
      masterEnvironmentId === null ||
      !canOperate
    ) {
      return;
    }
    const result = await promoteThread({
      environmentId: masterEnvironmentId,
      input: {
        environmentId: card.ordinaryThread.environmentId,
        threadId: card.ordinaryThread.id,
        title: card.title,
        description: card.description,
        projectKey: card.projectKey,
        projectLabel: card.projectLabel,
        stage: card.lane === "done" ? "done" : "doing",
      },
    });
    if (result._tag === "Success") {
      navigation.dispatch(StackActions.push("BoardTaskDetail", { cardKey: result.value.id }));
    } else {
      alertCommandFailure(t("Promote to task"), result);
    }
  };

  const handleMarkRead = (card: BoardCard) => {
    if (card.kind !== "ordinary" || !card.ordinaryThread) return;
    void visitThread({
      environmentId: card.ordinaryThread.environmentId,
      input: {
        threadId: card.ordinaryThread.id,
        visitedAt: new Date().toISOString(),
        opened: true,
      },
    });
  };

  const handleRetryEnrichment = async (card: BoardCard) => {
    if (card.kind !== "task" || !card.task || masterEnvironmentId === null || !canOperate) return;
    const result = await retryEnrichment({
      environmentId: masterEnvironmentId,
      input: {
        taskId: card.task.id,
        knownProjects: projects.slice(0, 120).map((project) => ({
          projectKey: project.projectKey,
          label: project.label,
        })),
      },
    });
    alertCommandFailure(t("Retry organize"), result);
  };

  const handleArchive = async (card: BoardCard) => {
    if (card.kind !== "task" || !card.task || masterEnvironmentId === null || !canOperate) return;
    const result = await archiveTask({
      environmentId: masterEnvironmentId,
      input: { taskId: card.task.id },
    });
    alertCommandFailure(t("Archive"), result);
  };

  const selectedProjectLabel =
    filters.projectKey === null
      ? t("All projects")
      : (projection.projectOptions.find((option) => option.projectKey === filters.projectKey)
          ?.label ?? t("All projects"));
  const selectedHostLabel =
    filters.filterEnvironmentId === null
      ? t("All hosts")
      : (environments.find((env) => env.environmentId === filters.filterEnvironmentId)
          ?.shortLabel ?? t("All hosts"));
  const showThreadGroupFilter = threadGroupsEnabled || projection.threadGroupOptions.length > 0;
  const selectedGroupLabel =
    effectiveThreadGroupId === null
      ? t("All groups")
      : effectiveThreadGroupId === BOARD_UNGROUPED_THREAD_GROUP_ID
        ? t("Ungrouped")
        : (projection.threadGroupOptions.find((option) => option.id === effectiveThreadGroupId)
            ?.name ?? t("All groups"));
  const doneWindowLabel =
    doneWindow === "6h"
      ? t("Done · 6h")
      : doneWindow === "24h"
        ? t("Done · 24h")
        : doneWindow === "3d"
          ? t("Done · 3d")
          : t("Done · 7d");

  const bottomPadding = Math.max(insets.bottom + 24, workspace?.bottomClearance ?? 24);

  const listHeader = (
    <View className="gap-2.5 pb-3">
      {searchOpen ? (
        <View className="flex-row items-center gap-2">
          <SearchField
            inputRef={searchInputRef}
            accessibilityLabel={t("Filter tasks…")}
            clearAccessibilityLabel={t("Clear search")}
            placeholder={t("Filter tasks…")}
            value={filters.query}
            onChangeText={(query) => setMobileBoardFilters({ query })}
          />
          <Button
            size="compact"
            tone="text"
            label={t("Cancel")}
            onPress={() => {
              setMobileBoardFilters({ query: "" });
              setSearchOpen(false);
            }}
          />
        </View>
      ) : canOperate && masterEnvironmentId !== null ? (
        <Pressable
          accessibilityRole="button"
          onPress={openQuickCapture}
          className="flex-row items-center gap-2 rounded-xl border border-border-subtle bg-grouped-card px-3.5 py-2.5 active:opacity-80"
        >
          <SymbolView name="plus" size={15} tintColorClassName="accent-icon-muted" />
          <Text className="min-w-0 flex-1 text-sm text-foreground-muted" numberOfLines={1}>
            {t("Jot down a task… (multi-line, images & files)")}
          </Text>
        </Pressable>
      ) : null}

      {/* Four swimlanes */}
      <SegmentedControl
        size="compact"
        options={BOARD_LANES.map((laneId) => {
          const count = stableLanes[laneId].length;
          const label = boardLaneLabel(laneId, t);
          return {
            value: laneId,
            label: count > 0 ? `${label} ${count}` : label,
          };
        })}
        selected={activeLane}
        onSelect={setActiveLane}
      />

      {/* Compact horizontal filter chips */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginHorizontal: -16 }}
        contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
      >
        <Chip
          size="small"
          icon="magnifyingglass"
          label={filters.query.trim() ? filters.query.trim() : t("Filter tasks…")}
          selected={searchOpen || filters.query.trim().length > 0}
          onPress={() => setSearchOpen((open) => !open)}
        />

        <Menu
          actions={[
            {
              id: ALL_VALUE,
              title: t("All projects"),
              state: filters.projectKey === null ? "on" : "off",
            },
            ...projection.projectOptions.map((option) => ({
              id: option.projectKey,
              title: `${option.label} (${option.count})`,
              state: (filters.projectKey === option.projectKey ? "on" : "off") as "on" | "off",
            })),
          ]}
          onPressAction={({ nativeEvent }) =>
            setMobileBoardFilters({
              projectKey: nativeEvent.event === ALL_VALUE ? null : nativeEvent.event,
            })
          }
        >
          <Chip
            size="small"
            label={selectedProjectLabel}
            trailingIcon="chevron.down"
            selected={filters.projectKey !== null}
          />
        </Menu>

        {showThreadGroupFilter ? (
          <Menu
            actions={[
              {
                id: ALL_VALUE,
                title: t("All groups"),
                state: effectiveThreadGroupId === null ? "on" : "off",
              },
              ...projection.threadGroupOptions.map((option) => ({
                id: option.id,
                title: option.name,
                state: (effectiveThreadGroupId === option.id ? "on" : "off") as "on" | "off",
              })),
              {
                id: BOARD_UNGROUPED_THREAD_GROUP_ID,
                title: t("Ungrouped"),
                state: effectiveThreadGroupId === BOARD_UNGROUPED_THREAD_GROUP_ID ? "on" : "off",
              },
            ]}
            onPressAction={({ nativeEvent }) =>
              setMobileBoardFilters({
                threadGroupId: nativeEvent.event === ALL_VALUE ? null : nativeEvent.event,
              })
            }
          >
            <Chip
              size="small"
              label={selectedGroupLabel}
              trailingIcon="chevron.down"
              selected={effectiveThreadGroupId !== null}
            />
          </Menu>
        ) : null}

        {environments.length > 1 ? (
          <Menu
            actions={[
              {
                id: ALL_VALUE,
                title: t("All hosts"),
                state: filters.filterEnvironmentId === null ? "on" : "off",
              },
              ...environments.map((env) => ({
                id: env.environmentId,
                title: env.label,
                state: (filters.filterEnvironmentId === env.environmentId ? "on" : "off") as
                  | "on"
                  | "off",
              })),
            ]}
            onPressAction={({ nativeEvent }) =>
              setMobileBoardFilters({
                filterEnvironmentId:
                  nativeEvent.event === ALL_VALUE ? null : (nativeEvent.event as EnvironmentId),
              })
            }
          >
            <Chip
              size="small"
              label={selectedHostLabel}
              trailingIcon="chevron.down"
              selected={filters.filterEnvironmentId !== null}
            />
          </Menu>
        ) : null}

        <Chip
          size="small"
          label={includeOrdinaryThreads ? t("All chats") : t("Tasks only")}
          selected={!includeOrdinaryThreads}
          onPress={() => setIncludeOrdinaryThreads(!includeOrdinaryThreads)}
        />

        <Menu
          actions={[
            { id: "6h", title: t("Last 6 hours"), state: doneWindow === "6h" ? "on" : "off" },
            { id: "24h", title: t("Last 24 hours"), state: doneWindow === "24h" ? "on" : "off" },
            { id: "3d", title: t("Last 3 days"), state: doneWindow === "3d" ? "on" : "off" },
            { id: "7d", title: t("Last 7 days"), state: doneWindow === "7d" ? "on" : "off" },
          ]}
          onPressAction={({ nativeEvent }) => {
            const next = nativeEvent.event;
            if (next === "6h" || next === "24h" || next === "3d" || next === "7d") {
              setDoneWindow(next satisfies BoardDoneWindow);
            }
          }}
        >
          <Chip size="small" label={doneWindowLabel} trailingIcon="chevron.down" />
        </Menu>
      </ScrollView>

      {!canOperate && masterEnvironmentId !== null ? (
        <Notice
          icon="exclamationmark.triangle"
          message={t("Board is read-only on this connection.")}
        />
      ) : null}
    </View>
  );

  const listEmpty =
    masterEnvironmentId === null ? (
      <View className="py-12">
        <EmptyState
          variant="plain"
          title={t("Host offline")}
          detail={t("Board is read-only on this connection.")}
        />
      </View>
    ) : !loading ? (
      <View className="py-12">
        <EmptyState
          variant="plain"
          title={t("No tasks in this lane")}
          detail={boardLaneLabel(activeLane, t)}
        />
      </View>
    ) : null;

  const listBody = (
    <View className="flex-1 bg-screen">
      <LegendList
        renderScrollComponent={NativeScrollView}
        contentInsetAdjustmentBehavior="automatic"
        alwaysBounceVertical
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        data={masterEnvironmentId === null ? [] : [...currentCards]}
        keyExtractor={(item) => item.key}
        estimatedItemSize={132}
        ListHeaderComponentStyle={{ zIndex: 1 }}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: bottomPadding,
          gap: 10,
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        renderItem={({ item }) => (
          <BoardCardRow
            card={item}
            canOperate={canOperate}
            onPress={handleOpenCard}
            onJumpToThread={handleJumpToThread}
            onMoveLane={(card, lane) => void handleMoveLane(card, lane)}
            onStartChat={handleStartChat}
            onConfirmDone={(card) => void handleConfirmDone(card)}
            onPromoteOrdinary={(card) => void handlePromoteOrdinary(card)}
            onMarkRead={handleMarkRead}
            onRetryEnrichment={(card) => void handleRetryEnrichment(card)}
            onArchive={(card) => void handleArchive(card)}
          />
        )}
      />
    </View>
  );

  if (Platform.OS === "ios") {
    return (
      <>
        <Toolbar placement="right">
          {!botTabHidden ? (
            <Toolbar.Button
              identifier="fork-board-open-bot"
              accessibilityLabel={t("Open Bot")}
              icon={{ type: "image", source: BOT_ICON, tinted: true }}
              tintColor={
                botAttention.hasAttention ? colors["--color-warning-foreground"] : undefined
              }
              onPress={() => selectTab("bot")}
            />
          ) : null}
          {canOperate ? (
            <Toolbar.Button
              identifier="fork-board-new-task"
              accessibilityLabel={t("New task")}
              icon="plus"
              onPress={openCreateTask}
            />
          ) : null}
          <Toolbar.Menu
            identifier="fork-board-more"
            accessibilityLabel={t("Board actions")}
            icon="ellipsis"
          >
            <Toolbar.MenuAction icon="archivebox" onPress={openArchive}>
              {t("Archived tasks")}
            </Toolbar.MenuAction>
            {canOperate ? (
              <Toolbar.MenuAction icon="slider.horizontal.3" onPress={openIntakeSettings}>
                {t("Board smart intake")}
              </Toolbar.MenuAction>
            ) : null}
          </Toolbar.Menu>
        </Toolbar>
        {listBody}
      </>
    );
  }

  return (
    <View className="flex-1 bg-header">
      <AppBar
        title={t("Project board")}
        titleContent={
          <WorkspaceConnectionTitle
            grow
            onPress={() => openSettings(navigation, "SettingsEnvironments")}
            brand={<SharedSlotTitle tab="board" />}
          />
        }
        actions={[
          ...(!botTabHidden
            ? [
                {
                  accessibilityLabel: t("Open Bot"),
                  icon: "fork.bot" as const,
                  tintColor: botAttention.hasAttention
                    ? colors["--color-warning-foreground"]
                    : undefined,
                  onPress: () => selectTab("bot"),
                },
              ]
            : []),
          ...(canOperate
            ? [
                {
                  accessibilityLabel: t("New task"),
                  icon: "plus" as const,
                  onPress: openCreateTask,
                },
              ]
            : []),
          {
            accessibilityLabel: t("Archived tasks"),
            icon: "archivebox",
            overflowOnly: true,
            onPress: openArchive,
          },
          ...(canOperate
            ? [
                {
                  accessibilityLabel: t("Board smart intake"),
                  icon: "slider.horizontal.3" as const,
                  overflowOnly: true,
                  onPress: openIntakeSettings,
                },
              ]
            : []),
        ]}
      />
      <ScreenContent>{listBody}</ScreenContent>
    </View>
  );
}
