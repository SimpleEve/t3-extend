// fork: four-swimlane cross-environment project board page (To do / Doing / Needs review / Done, Done time window, draft-chat card link).
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  applyBoardGroupOrder,
  applyBoardLaneOrder,
  BOARD_UNGROUPED_THREAD_GROUP_ID,
  boardProjectGroupKey,
  captureBoardLaneOrder,
  EMPTY_BOARD_LANE_ORDER,
  reconcileBoardGroupOrder,
  reconcileBoardLaneOrder,
  sameBoardLaneOrder,
  type BoardCard,
  type BoardDoneWindow,
  type BoardLaneId,
  type BoardLaneOrderSnapshot,
  type BoardThreadGroupOption,
} from "@t3tools/client-runtime/fork/board/boardProjection";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ForkBoardActiveStage,
  ForkBoardTask,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArchiveIcon, LayoutGridIcon, PlusIcon, Rows3Icon, Settings2Icon } from "lucide-react";
import { useState } from "react";

import { ThreadGroupIcon } from "../../components/ProjectFavicon";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { SidebarInset } from "../../components/ui/sidebar";
import { toastManager } from "../../components/ui/toast";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { useT } from "../../hooks/useT";
import { useThreadActions } from "../../hooks/useThreadActions";
import { ensureLocalApi } from "../../localApi";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { BoardDetailDrawer } from "./BoardDetailDrawer";
import { BoardArchiveSheet, BoardCreateTaskDialog } from "./BoardDialogs";
import { BoardLane } from "./BoardLane";
import { BoardProjectBadge } from "./BoardProjectBadge";
import { ForkBoardIntakeSettingsDialog } from "./ForkBoardIntakeSettingsDialog";
import { ForkBoardQuickCaptureBar } from "./ForkBoardQuickCaptureBar";
import { useOpenBoardTaskChat } from "./boardDraftLinkStore";
import { forkBoardCommands, useBoardUiStore, useProjectedBoard } from "./boardStore";

const ALL_VALUE = "__all__";
const EMPTY_GROUPS_VALUE = "__empty_groups__";
const LANES: ReadonlyArray<BoardLaneId> = ["todo", "doing", "review", "done"];

function BoardThreadGroupSelect({
  value,
  options,
  onChange,
}: {
  readonly value: string | null;
  readonly options: ReadonlyArray<BoardThreadGroupOption>;
  readonly onChange: (threadGroupId: string | null) => void;
}) {
  const t = useT();
  const selectedOption =
    value !== null && value !== BOARD_UNGROUPED_THREAD_GROUP_ID
      ? (options.find((option) => option.id === value) ?? null)
      : null;

  return (
    <Select
      value={value ?? ALL_VALUE}
      onValueChange={(next) => onChange(!next || next === ALL_VALUE ? null : next)}
    >
      <SelectTrigger
        size="compact"
        variant="ghost"
        aria-label={t("Filter by thread group")}
        data-board-filter="thread-group"
      >
        <SelectValue>
          {selectedOption !== null ? (
            <span className="inline-flex max-w-36 min-w-0 items-center gap-1.5">
              <ThreadGroupIcon icon={selectedOption.icon} className="size-3.5 shrink-0" />
              <span className="truncate">{selectedOption.name}</span>
            </span>
          ) : value === BOARD_UNGROUPED_THREAD_GROUP_ID ? (
            t("Ungrouped")
          ) : (
            t("All groups")
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value={ALL_VALUE}>{t("All groups")}</SelectItem>
        {options.length > 0 ? (
          <>
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ThreadGroupIcon icon={option.icon} className="size-3.5 shrink-0" />
                  <span className="truncate">{option.name}</span>
                </span>
              </SelectItem>
            ))}
            <SelectSeparator />
            <SelectItem value={BOARD_UNGROUPED_THREAD_GROUP_ID}>{t("Ungrouped")}</SelectItem>
          </>
        ) : (
          <SelectItem value={EMPTY_GROUPS_VALUE} disabled>
            {t("No thread groups yet")}
          </SelectItem>
        )}
      </SelectPopup>
    </Select>
  );
}

function sameStringArray(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function toastCommandFailure(
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  toastManager.add({
    type: "error",
    title: failure instanceof Error ? failure.message : String(failure),
  });
}

export function BoardPage() {
  const t = useT();
  const gt = useGT();
  const navigate = useNavigate();
  const {
    masterEnvironmentId,
    loading,
    environments,
    projects,
    projectVisualsByKey,
    projection,
    threadGroupsEnabled,
    effectiveThreadGroupId,
    intakeSettings,
    canOperate,
  } = useProjectedBoard();
  const { openTaskChat } = useOpenBoardTaskChat();
  const [intakeSettingsOpen, setIntakeSettingsOpen] = useState(false);
  const [selectedCardKey, setSelectedCardKey] = useState<string | null>(null);
  const [fallbackSelectedCard, setFallbackSelectedCard] = useState<BoardCard | null>(null);

  const projectKey = useBoardUiStore((state) => state.projectKey);
  const filterEnvironmentId = useBoardUiStore((state) => state.filterEnvironmentId);
  const layout = useBoardUiStore((state) => state.layout);
  const includeOrdinaryThreads = useBoardUiStore((state) => state.includeOrdinaryThreads);
  const doneWindow = useBoardUiStore((state) => state.doneWindow);
  const searchQuery = useBoardUiStore((state) => state.searchQuery);
  const createDialogOpen = useBoardUiStore((state) => state.createDialogOpen);
  const createDialogStage = useBoardUiStore((state) => state.createDialogStage);
  const archiveSheetOpen = useBoardUiStore((state) => state.archiveSheetOpen);

  const setProjectKey = useBoardUiStore((state) => state.setProjectKey);
  const setFilterEnvironmentId = useBoardUiStore((state) => state.setFilterEnvironmentId);
  const setThreadGroupId = useBoardUiStore((state) => state.setThreadGroupId);
  const setLayout = useBoardUiStore((state) => state.setLayout);
  const setIncludeOrdinaryThreads = useBoardUiStore((state) => state.setIncludeOrdinaryThreads);
  const setDoneWindow = useBoardUiStore((state) => state.setDoneWindow);
  const setSearchQuery = useBoardUiStore((state) => state.setSearchQuery);
  const openCreateDialog = useBoardUiStore((state) => state.openCreateDialog);
  const closeCreateDialog = useBoardUiStore((state) => state.closeCreateDialog);
  const setArchiveSheetOpen = useBoardUiStore((state) => state.setArchiveSheetOpen);
  const setBotDockOpen = useBoardUiStore((state) => state.setBotDockOpen);

  const moveStage = useAtomCommand(forkBoardCommands.moveStage, { reportFailure: false });
  const archiveTask = useAtomCommand(forkBoardCommands.archiveTask, { reportFailure: false });
  const { archiveThread } = useThreadActions();
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const updateTask = useAtomCommand(forkBoardCommands.updateTask, { reportFailure: false });
  const setManualNeedsYou = useAtomCommand(forkBoardCommands.setManualNeedsYou, {
    reportFailure: false,
  });
  const promoteThread = useAtomCommand(forkBoardCommands.promoteThread, { reportFailure: false });
  const retryEnrichment = useAtomCommand(forkBoardCommands.retryEnrichment, {
    reportFailure: false,
  });
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });

  // Sort once when entering the board or changing filters; keep card positions stable while
  // viewing so running threads never jump under the pointer.
  const orderResetKey = [
    masterEnvironmentId ?? "",
    loading ? "loading" : "ready",
    projectKey ?? "",
    filterEnvironmentId ?? "",
    effectiveThreadGroupId ?? "",
    includeOrdinaryThreads ? "all" : "tasks",
    doneWindow,
    searchQuery.trim(),
    layout,
  ].join("\u0000");

  const [stableOrderState, setStableOrderState] = useState<{
    readonly resetKey: string;
    readonly laneOrder: BoardLaneOrderSnapshot;
    readonly groupOrder: ReadonlyArray<string>;
  }>(() => ({
    resetKey: orderResetKey,
    laneOrder: captureBoardLaneOrder(projection.lanes),
    groupOrder: projection.projectGroups.map((group) => boardProjectGroupKey(group.projectKey)),
  }));

  const baseLaneOrder =
    stableOrderState.resetKey === orderResetKey
      ? stableOrderState.laneOrder
      : EMPTY_BOARD_LANE_ORDER;
  const baseGroupOrder =
    stableOrderState.resetKey === orderResetKey ? stableOrderState.groupOrder : [];

  const nextLaneOrder = reconcileBoardLaneOrder(baseLaneOrder, projection.lanes);
  const nextGroupOrder = reconcileBoardGroupOrder(baseGroupOrder, projection.projectGroups);

  if (
    stableOrderState.resetKey !== orderResetKey ||
    !sameBoardLaneOrder(stableOrderState.laneOrder, nextLaneOrder) ||
    !sameStringArray(stableOrderState.groupOrder, nextGroupOrder)
  ) {
    setStableOrderState({
      resetKey: orderResetKey,
      laneOrder: nextLaneOrder,
      groupOrder: nextGroupOrder,
    });
  }

  const stableLanes = applyBoardLaneOrder(projection.lanes, nextLaneOrder);
  const stableProjectGroups = applyBoardGroupOrder(
    projection.projectGroups,
    nextGroupOrder,
    nextLaneOrder,
  );

  const allVisibleCards: ReadonlyArray<BoardCard> = [
    ...stableLanes.todo,
    ...stableLanes.doing,
    ...stableLanes.review,
    ...stableLanes.done,
    ...projection.olderDone,
  ];
  const liveSelectedCard =
    selectedCardKey === null
      ? null
      : (allVisibleCards.find((card) => card.key === selectedCardKey) ?? null);
  // Keep an open ordinary-thread drawer alive even if viewing it marks it read outside doneWindow.
  const selectedCard =
    liveSelectedCard ??
    (selectedCardKey !== null && fallbackSelectedCard?.key === selectedCardKey
      ? fallbackSelectedCard
      : null);

  const handleSelectCard = (card: BoardCard) => {
    setSelectedCardKey(card.key);
    setFallbackSelectedCard(card.kind === "ordinary" ? card : null);
  };

  const handleSelectTaskId = (taskId: string) => {
    setSelectedCardKey(taskId);
    setFallbackSelectedCard(null);
  };

  const handleCloseDrawer = () => {
    setSelectedCardKey(null);
    setFallbackSelectedCard(null);
  };

  const handleJumpToThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    handleCloseDrawer();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId }),
    });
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
      toastManager.add({ type: "success", title: t("Task promoted to board") });
      handleSelectTaskId(result.value.id);
    } else {
      toastCommandFailure(result);
    }
  };

  const handleStartChatForTask = async (task: ForkBoardTask) => {
    if (masterEnvironmentId === null) return;
    const outcome = await openTaskChat({ task, masterEnvironmentId });
    if (outcome.opened) {
      handleCloseDrawer();
      return;
    }
    if (outcome.reason === "missing_project") {
      handleSelectTaskId(task.id);
      toastManager.add({
        type: "warning",
        title: t("Select a project first to start a chat"),
      });
      return;
    }
    toastManager.add({ type: "error", title: t("Could not open draft chat") });
  };

  const handleStartChatForCard = (card: BoardCard) => {
    if (card.kind !== "task" || !card.task) return;
    void handleStartChatForTask(card.task);
  };

  const handleConfirmDone = async (card: BoardCard) => {
    if (card.kind !== "task" || !card.task || masterEnvironmentId === null || !canOperate) return;
    const result = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: card.task.id, stage: "done" },
    });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Marked as done") });
    } else {
      toastCommandFailure(result);
    }
  };

  const handleArchiveTask = async (taskId: string) => {
    if (masterEnvironmentId === null || !canOperate) return false;
    const result = await archiveTask({ environmentId: masterEnvironmentId, input: { taskId } });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Task archived") });
      return true;
    }
    toastCommandFailure(result);
    return false;
  };

  const handleArchiveCard = async (card: BoardCard) => {
    if (card.lane !== "done" || !canOperate) return;
    if (card.task) {
      await handleArchiveTask(card.task.id);
      return;
    }
    const thread = card.ordinaryThread;
    if (!thread) return;
    if (confirmThreadArchive) {
      const confirmed = await settlePromise(() =>
        ensureLocalApi().dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    const result = await archiveThread(scopeThreadRef(thread.environmentId, thread.id));
    toastCommandFailure(result);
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
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: t("Retrying background organization…"),
      });
    } else {
      toastCommandFailure(result);
    }
  };

  const handleMarkThreadRead = (card: BoardCard) => {
    if (card.kind !== "ordinary" || !card.ordinaryThread) return;
    const ref = scopeThreadRef(card.ordinaryThread.environmentId, card.ordinaryThread.id);
    const visitedAt = new Date().toISOString();
    useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt);
    void visitThread({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        visitedAt,
        opened: true,
      },
    });
  };

  const handleDropCard = async (
    cardKey: string,
    targetLane: BoardLaneId,
    targetGroup?: { readonly projectKey: string | null; readonly projectLabel: string | null },
  ) => {
    if (masterEnvironmentId === null || !canOperate) return;
    const card = allVisibleCards.find((entry) => entry.key === cardKey);
    if (!card || card.kind !== "task" || !card.task) return;

    if (targetGroup !== undefined && card.projectKey !== targetGroup.projectKey) {
      const projectResult = await updateTask({
        environmentId: masterEnvironmentId,
        input: {
          taskId: card.task.id,
          projectKey: targetGroup.projectKey,
          projectLabel: targetGroup.projectLabel,
        },
      });
      if (projectResult._tag !== "Success") {
        toastCommandFailure(projectResult);
      }
    }

    if (targetLane === "review") {
      if (!card.task.manualNeedsYou) {
        const result = await setManualNeedsYou({
          environmentId: masterEnvironmentId,
          input: { taskId: card.task.id, manualNeedsYou: true },
        });
        if (result._tag !== "Success") toastCommandFailure(result);
      }
      return;
    }

    if (card.task.manualNeedsYou) {
      const clearResult = await setManualNeedsYou({
        environmentId: masterEnvironmentId,
        input: { taskId: card.task.id, manualNeedsYou: false },
      });
      if (clearResult._tag !== "Success") toastCommandFailure(clearResult);
    }
    const targetStage = targetLane as ForkBoardActiveStage;
    const stageResult = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: card.task.id, stage: targetStage },
    });
    if (stageResult._tag !== "Success") toastCommandFailure(stageResult);
  };

  const selectedProjectLabel =
    projectKey === null
      ? t("All projects")
      : (projection.projectOptions.find((option) => option.projectKey === projectKey)?.label ??
        t("All projects"));

  const selectedHostLabel =
    filterEnvironmentId === null
      ? t("All hosts")
      : (environments.find((env) => env.environmentId === filterEnvironmentId)?.label ??
        t("All hosts"));

  const showThreadGroupFilter = threadGroupsEnabled || projection.threadGroupOptions.length > 0;

  const selectedOrdinaryLabel = includeOrdinaryThreads ? t("All chats") : t("Tasks only");

  const selectedDoneWindowLabel =
    doneWindow === "6h"
      ? t("Done · 6h")
      : doneWindow === "24h"
        ? t("Done · 24h")
        : doneWindow === "3d"
          ? t("Done · 3d")
          : t("Done · 7d");

  const handleDoneWindowChange = (value: string | null) => {
    if (value === "6h" || value === "24h" || value === "3d" || value === "7d") {
      setDoneWindow(value satisfies BoardDoneWindow);
    }
  };

  return (
    <SidebarInset className="flex h-svh min-h-0 flex-col overflow-hidden md:h-dvh">
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <h1 className="shrink-0 text-sm font-medium tracking-tight text-foreground">
            {t("Project board")}
          </h1>

          <div className="hidden items-center gap-1.5 lg:flex">
            <Select
              value={projectKey ?? ALL_VALUE}
              onValueChange={(value) => setProjectKey(!value || value === ALL_VALUE ? null : value)}
            >
              <SelectTrigger size="compact" variant="ghost">
                <SelectValue>{selectedProjectLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_VALUE}>{t("All projects")}</SelectItem>
                {projection.projectOptions.map((option) => (
                  <SelectItem key={option.projectKey} value={option.projectKey}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            {showThreadGroupFilter ? (
              <BoardThreadGroupSelect
                value={effectiveThreadGroupId}
                options={projection.threadGroupOptions}
                onChange={setThreadGroupId}
              />
            ) : null}

            <Select
              value={filterEnvironmentId ?? ALL_VALUE}
              onValueChange={(value) =>
                setFilterEnvironmentId(
                  !value || value === ALL_VALUE ? null : (value as EnvironmentId),
                )
              }
            >
              <SelectTrigger size="compact" variant="ghost">
                <SelectValue>{selectedHostLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_VALUE}>{t("All hosts")}</SelectItem>
                {environments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>

            <Select
              value={includeOrdinaryThreads ? "all" : "tasks"}
              onValueChange={(value) => setIncludeOrdinaryThreads(value !== "tasks")}
            >
              <SelectTrigger size="compact" variant="ghost">
                <SelectValue>{selectedOrdinaryLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="all">{t("All chats")}</SelectItem>
                <SelectItem value="tasks">{t("Tasks only")}</SelectItem>
              </SelectPopup>
            </Select>

            <div className="w-36">
              <Input
                size="sm"
                value={searchQuery}
                placeholder={t("Filter tasks…")}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          </div>
        </div>

        {/* Top-right Done time window selector + restrained icon-first action bar */}
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          <Select value={doneWindow} onValueChange={handleDoneWindowChange}>
            <SelectTrigger size="compact" variant="ghost">
              <SelectValue>{selectedDoneWindowLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="6h">{t("Last 6 hours")}</SelectItem>
              <SelectItem value="24h">{t("Last 24 hours")}</SelectItem>
              <SelectItem value="3d">{t("Last 3 days")}</SelectItem>
              <SelectItem value="7d">{t("Last 7 days")}</SelectItem>
            </SelectPopup>
          </Select>

          <SharedTooltipTrigger
            render={
              <Button
                aria-label={layout === "flat" ? t("Group by project") : t("Flat view")}
                size="icon-sm"
                variant="ghost"
                onClick={() => setLayout(layout === "flat" ? "grouped" : "flat")}
              />
            }
            label={layout === "flat" ? t("Group by project") : t("Flat view")}
          >
            {layout === "flat" ? (
              <LayoutGridIcon className="size-4" />
            ) : (
              <Rows3Icon className="size-4" />
            )}
          </SharedTooltipTrigger>

          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Archived tasks")}
                size="icon-sm"
                variant="ghost"
                onClick={() => setArchiveSheetOpen(true)}
              />
            }
            label={t("Archived tasks")}
          >
            <ArchiveIcon className="size-4" />
          </SharedTooltipTrigger>

          {canOperate ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("Board smart intake")}
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => setIntakeSettingsOpen(true)}
                />
              }
              label={t("Board smart intake")}
            >
              <Settings2Icon className="size-4" />
            </SharedTooltipTrigger>
          ) : null}

          {canOperate ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("New task")}
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => openCreateDialog("todo")}
                />
              }
              label={t("New task")}
            >
              <PlusIcon className="size-4" />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </WorkspacePageHeader>

      {/* Compact filter strip for narrow viewports */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3.5 py-2 lg:hidden">
        <Select
          value={projectKey ?? ALL_VALUE}
          onValueChange={(value) => setProjectKey(!value || value === ALL_VALUE ? null : value)}
        >
          <SelectTrigger size="compact" variant="ghost">
            <SelectValue>{selectedProjectLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ALL_VALUE}>{t("All projects")}</SelectItem>
            {projection.projectOptions.map((option) => (
              <SelectItem key={option.projectKey} value={option.projectKey}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        {showThreadGroupFilter ? (
          <BoardThreadGroupSelect
            value={effectiveThreadGroupId}
            options={projection.threadGroupOptions}
            onChange={setThreadGroupId}
          />
        ) : null}

        <Select
          value={filterEnvironmentId ?? ALL_VALUE}
          onValueChange={(value) =>
            setFilterEnvironmentId(!value || value === ALL_VALUE ? null : (value as EnvironmentId))
          }
        >
          <SelectTrigger size="compact" variant="ghost">
            <SelectValue>{selectedHostLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ALL_VALUE}>{t("All hosts")}</SelectItem>
            {environments.map((env) => (
              <SelectItem key={env.environmentId} value={env.environmentId}>
                {env.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        <Select
          value={includeOrdinaryThreads ? "all" : "tasks"}
          onValueChange={(value) => setIncludeOrdinaryThreads(value !== "tasks")}
        >
          <SelectTrigger size="compact" variant="ghost">
            <SelectValue>{selectedOrdinaryLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">{t("All chats")}</SelectItem>
            <SelectItem value="tasks">{t("Tasks only")}</SelectItem>
          </SelectPopup>
        </Select>

        <div className="min-w-36 flex-1">
          <Input
            size="sm"
            value={searchQuery}
            placeholder={t("Filter tasks…")}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </div>
      </div>

      {!canOperate ? (
        <div className="border-b border-border/60 bg-muted/35 px-4 py-1.5 text-xs text-muted-foreground">
          {t("Board is read-only on this connection.")}
        </div>
      ) : null}

      <ForkBoardQuickCaptureBar
        masterEnvironmentId={masterEnvironmentId}
        activeProjectKey={projectKey}
        activeEnvironmentId={filterEnvironmentId}
        projects={projects}
        projectVisualsByKey={projectVisualsByKey}
        canOperate={canOperate}
      />

      {/* Main four-swimlane workspace */}
      {layout === "flat" ? (
        <div className="flex min-h-0 flex-1 gap-4 overflow-x-auto px-4 py-3">
          {LANES.map((laneId) => (
            <BoardLane
              key={laneId}
              laneId={laneId}
              cards={stableLanes[laneId]}
              projectVisualsByKey={projectVisualsByKey}
              selectedCardKey={selectedCardKey}
              canOperate={canOperate}
              onSelectCard={handleSelectCard}
              onJumpToThread={handleJumpToThread}
              onPromoteOrdinary={(card) => void handlePromoteOrdinary(card)}
              onStartChat={handleStartChatForCard}
              onConfirmDone={(card) => void handleConfirmDone(card)}
              onArchive={handleArchiveCard}
              onMarkThreadRead={handleMarkThreadRead}
              onRetryEnrichment={(card) => void handleRetryEnrichment(card)}
              onQuickCreate={(stage) => openCreateDialog(stage)}
              onDropCard={(cardKey, targetLane) => void handleDropCard(cardKey, targetLane)}
            />
          ))}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-3">
          {/* Shared sticky lane headers for grouped view */}
          <div className="sticky top-0 z-10 grid min-w-[54rem] grid-cols-4 gap-4 border-b border-border/60 bg-background/95 pb-2 backdrop-blur-xs">
            {LANES.map((laneId) => {
              const label =
                laneId === "todo"
                  ? t("To do", undefined, "board")
                  : laneId === "doing"
                    ? t("Doing", undefined, "board")
                    : laneId === "review"
                      ? t("Needs review", undefined, "board")
                      : t("Done", undefined, "board");
              return (
                <div key={laneId} className="flex items-center gap-2 px-1">
                  {laneId === "review" ? (
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                  ) : null}
                  {laneId === "done" ? (
                    <span className="size-1.5 rounded-full bg-success/70" aria-hidden />
                  ) : null}
                  <span className="text-xs font-medium tracking-wide text-muted-foreground">
                    {label}
                  </span>
                  <span className="font-mono text-2xs text-muted-foreground/75">
                    {stableLanes[laneId].length}
                  </span>
                </div>
              );
            })}
          </div>

          {stableProjectGroups.length === 0 ? (
            <p className="py-12 text-center text-xs text-muted-foreground">
              {t("No tasks in this lane")}
            </p>
          ) : (
            stableProjectGroups.map((group) => (
              <div
                key={group.projectKey ?? "__unassigned__"}
                className="flex min-w-[54rem] flex-col gap-2"
              >
                <div className="flex items-center gap-2 border-b border-border/50 pb-1.5">
                  {group.projectKey === null ? (
                    <h3 className="text-xs font-medium text-foreground">{t("Unassigned")}</h3>
                  ) : (
                    <BoardProjectBadge
                      size="sm"
                      projectLabel={group.label}
                      visual={projectVisualsByKey.get(group.projectKey)}
                    />
                  )}
                  <span className="font-mono text-2xs text-muted-foreground/75">{group.count}</span>
                </div>
                <div className="grid grid-cols-4 gap-4">
                  {LANES.map((laneId) => (
                    <BoardLane
                      key={laneId}
                      laneId={laneId}
                      cards={group.lanes[laneId]}
                      projectVisualsByKey={projectVisualsByKey}
                      selectedCardKey={selectedCardKey}
                      canOperate={canOperate}
                      compactHeader
                      onSelectCard={handleSelectCard}
                      onJumpToThread={handleJumpToThread}
                      onPromoteOrdinary={(card) => void handlePromoteOrdinary(card)}
                      onStartChat={handleStartChatForCard}
                      onConfirmDone={(card) => void handleConfirmDone(card)}
                      onArchive={handleArchiveCard}
                      onMarkThreadRead={handleMarkThreadRead}
                      onRetryEnrichment={(card) => void handleRetryEnrichment(card)}
                      onDropCard={(cardKey, targetLane) =>
                        void handleDropCard(cardKey, targetLane, {
                          projectKey: group.projectKey,
                          projectLabel: group.projectKey === null ? null : group.label,
                        })
                      }
                    />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      <BoardDetailDrawer
        card={selectedCard}
        masterEnvironmentId={masterEnvironmentId}
        environments={environments}
        projects={projects}
        projectVisualsByKey={projectVisualsByKey}
        canOperate={canOperate}
        onClose={handleCloseDrawer}
        onArchiveTask={handleArchiveTask}
        onJumpToThread={handleJumpToThread}
        onOpenMasterBot={() => setBotDockOpen(true)}
        onPromoted={handleSelectTaskId}
        onRetryEnrichment={(card) => void handleRetryEnrichment(card)}
      />

      <BoardCreateTaskDialog
        open={createDialogOpen}
        defaultStage={createDialogStage}
        masterEnvironmentId={masterEnvironmentId}
        projects={projects}
        environments={environments}
        onOpenChange={(open) => (!open ? closeCreateDialog() : openCreateDialog(createDialogStage))}
        onCreated={(task) => handleSelectTaskId(task.id)}
        onCreatedAndStartChat={(task) => void handleStartChatForTask(task)}
      />

      <BoardArchiveSheet
        open={archiveSheetOpen}
        archivedCards={projection.archived}
        olderDoneCards={projection.olderDone}
        projectVisualsByKey={projectVisualsByKey}
        masterEnvironmentId={masterEnvironmentId}
        canOperate={canOperate}
        onOpenChange={setArchiveSheetOpen}
        onArchiveTask={handleArchiveTask}
        onSelectCard={handleSelectCard}
      />

      <ForkBoardIntakeSettingsDialog
        open={intakeSettingsOpen}
        masterEnvironmentId={masterEnvironmentId}
        intakeSettings={intakeSettings}
        onOpenChange={setIntakeSettingsOpen}
      />
    </SidebarInset>
  );
}
