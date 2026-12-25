// fork: mobile detail page for board tasks and ordinary threads (Markdown view/edit, inline approvals, acceptance checklist, attachments, Start chat & Send to Bot).
import { buildSendToBotTaskPrompt } from "@t3tools/client-runtime/fork/board/boardDraftBrief";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FORK_BOARD_TASK_KINDS,
  FORK_BOT_PROJECT_ID_PREFIX,
  type EnvironmentId,
  type ForkBoardAcceptanceItem,
  type ForkBoardActiveStage,
  type ForkBoardAttachment,
  type ForkBoardPriority,
  type ForkBoardTask,
  type ForkBoardTaskKind,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppBar, type AppBarAction, type AppBarMenuItem } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { useSelectWorkspaceDetail } from "../../features/layout/workspace/useSelectWorkspaceDetail";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  BoardAttachmentPickerRow,
  BoardDraftAttachmentsStrip,
  BoardSavedAttachmentsList,
} from "./BoardAttachmentsSection";
import { BoardInlinePendingActions } from "./BoardInlinePendingActions";
import { useMobileBoardAttachmentUploads } from "./boardAttachmentUpload";
import { useOpenBoardTaskChat } from "./boardDraftLinkStore";
import {
  forkBoardCommands,
  refreshForkBotState,
  setMobileBotSelectedTopic,
  useProjectedBoard,
} from "./boardStore";
import {
  boardCardStatusMeta,
  boardLaneLabel,
  boardPriorityLabel,
  boardTaskKindBadgeClasses,
  boardTaskKindLabel,
} from "./boardTaskMeta";

const NONE_OPTION = "__none__";
let clientIdCounter = 0;

function nextAcId(): string {
  clientIdCounter += 1;
  return `ac:${Date.now().toString(36)}-${clientIdCounter}`;
}

function normalizeEditableStage(stage: ForkBoardTask["stage"] | undefined): ForkBoardActiveStage {
  if (stage === "doing" || stage === "done") return stage;
  return "todo";
}

function alertCommandFailure(
  title: string,
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  Dialog.alert(title, failure instanceof Error ? failure.message : String(failure));
}

export type BoardTaskDetailRouteParams = {
  readonly cardKey: string;
  readonly ordinaryEnvironmentId?: string;
  readonly ordinaryThreadId?: string;
};

export function BoardTaskDetailScreen({ route }: StaticScreenProps<BoardTaskDetailRouteParams>) {
  const t = useT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const markdownStyles = useMarkdownPreviewStyles();
  const selectDetail = useSelectWorkspaceDetail();
  const rawProjects = useProjects();
  const { openTaskChat } = useOpenBoardTaskChat();

  const { masterEnvironmentId, environments, projects, projection, canOperate } = useProjectedBoard(
    { unfiltered: true },
  );

  const allCards = [
    ...projection.lanes.todo,
    ...projection.lanes.doing,
    ...projection.lanes.review,
    ...projection.lanes.done,
    ...projection.olderDone,
    ...projection.archived,
  ];
  const card = allCards.find((entry) => entry.key === route.params.cardKey) ?? null;
  const task = card?.task ?? null;

  const updateTask = useAtomCommand(forkBoardCommands.updateTask, { reportFailure: false });
  const moveStage = useAtomCommand(forkBoardCommands.moveStage, { reportFailure: false });
  const archiveTask = useAtomCommand(forkBoardCommands.archiveTask, { reportFailure: false });
  const deleteTask = useAtomCommand(forkBoardCommands.deleteTask, { reportFailure: false });
  const unlinkThread = useAtomCommand(forkBoardCommands.unlinkThread, { reportFailure: false });
  const promoteThread = useAtomCommand(forkBoardCommands.promoteThread, { reportFailure: false });
  const setManualNeedsYou = useAtomCommand(forkBoardCommands.setManualNeedsYou, {
    reportFailure: false,
  });
  const newBotTopic = useAtomCommand(forkBoardCommands.newBotTopic, { reportFailure: false });
  const uploads = useMobileBoardAttachmentUploads(masterEnvironmentId);

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(task?.title ?? card?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [stage, setStage] = useState<ForkBoardActiveStage>(normalizeEditableStage(task?.stage));
  const [priority, setPriority] = useState<ForkBoardPriority>(task?.priority ?? "medium");
  const [taskKind, setTaskKind] = useState<string>(task?.taskKind ?? NONE_OPTION);
  const [projectKey, setProjectKey] = useState<string>(task?.projectKey ?? NONE_OPTION);
  const [preferredEnvId, setPreferredEnvId] = useState<string>(
    task?.preferredEnvironmentId ?? NONE_OPTION,
  );
  const [rawInput, setRawInput] = useState(task?.rawInput ?? "");
  const [confirmedScope, setConfirmedScope] = useState(task?.confirmedScope ?? "");
  const [constraints, setConstraints] = useState(task?.constraints ?? "");
  const [savedAttachments, setSavedAttachments] = useState<ReadonlyArray<ForkBoardAttachment>>(
    task?.attachments ?? [],
  );
  const [newAcceptanceText, setNewAcceptanceText] = useState("");
  const [chatPickerOpen, setChatPickerOpen] = useState(false);
  const [chatPickerStarter, setChatPickerStarter] = useState<string | undefined>(undefined);
  const [chatPickerEnvId, setChatPickerEnvId] = useState<string>(
    task?.preferredEnvironmentId ??
      masterEnvironmentId ??
      environments[0]?.environmentId ??
      NONE_OPTION,
  );
  const [chatPickerProjectId, setChatPickerProjectId] = useState<string>(NONE_OPTION);

  const startEditing = () => {
    if (!task) return;
    setTitle(task.title);
    setDescription(task.description);
    setStage(normalizeEditableStage(task.stage));
    setPriority(task.priority);
    setTaskKind(task.taskKind ?? NONE_OPTION);
    setProjectKey(task.projectKey ?? NONE_OPTION);
    setPreferredEnvId(task.preferredEnvironmentId ?? NONE_OPTION);
    setRawInput(task.rawInput);
    setConfirmedScope(task.confirmedScope);
    setConstraints(task.constraints);
    setSavedAttachments(task.attachments ?? []);
    setEditing(true);
  };

  const cancelEditing = () => {
    uploads.clearItems();
    setEditing(false);
  };

  const handleSave = async () => {
    if (!task || masterEnvironmentId === null || !canOperate || saving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    if (uploads.hasUploading) {
      Dialog.alert(t("Attachments"), t("Wait for attachments to finish uploading"));
      return;
    }
    if (uploads.hasFailed) {
      Dialog.alert(
        t("Attachments"),
        t("Some attachments failed to upload. Retry or remove them before saving."),
      );
      return;
    }
    setSaving(true);
    let nextProjectKey: string | null = null;
    let nextProjectLabel: string | null = null;
    if (projectKey !== NONE_OPTION) {
      const chosen = projects.find((entry) => entry.projectKey === projectKey) ?? null;
      nextProjectKey = chosen?.projectKey ?? projectKey;
      nextProjectLabel =
        chosen?.label ?? (task.projectKey === projectKey ? task.projectLabel : projectKey);
    }
    const chosenEnv = preferredEnvId === NONE_OPTION ? null : (preferredEnvId as EnvironmentId);
    const nextKind: ForkBoardTaskKind | null =
      taskKind !== NONE_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
        ? (taskKind as ForkBoardTaskKind)
        : null;
    const nextAttachments = [...savedAttachments, ...uploads.toReadyAttachments()];

    const updateResult = await updateTask({
      environmentId: masterEnvironmentId,
      input: {
        taskId: task.id,
        title: trimmedTitle,
        description: description.trim(),
        priority,
        taskKind: nextKind,
        projectKey: nextProjectKey,
        projectLabel: nextProjectLabel,
        preferredEnvironmentId: chosenEnv,
        rawInput,
        confirmedScope,
        constraints,
        attachments: nextAttachments,
      },
    });
    if (updateResult._tag !== "Success") {
      setSaving(false);
      alertCommandFailure(t("Save"), updateResult);
      return;
    }
    if (normalizeEditableStage(task.stage) !== stage) {
      const stageResult = await moveStage({
        environmentId: masterEnvironmentId,
        input: { taskId: task.id, stage },
      });
      if (stageResult._tag !== "Success") {
        setSaving(false);
        alertCommandFailure(t("Stage"), stageResult);
        return;
      }
    }
    uploads.clearItems({ keepUploadedOnServer: true });
    setEditing(false);
    setSaving(false);
  };

  const updateAcceptance = async (next: ReadonlyArray<ForkBoardAcceptanceItem>) => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const result = await updateTask({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id, acceptance: [...next] },
    });
    alertCommandFailure(t("Acceptance criteria"), result);
  };

  const handleOpenThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(threadId) },
    });
  };

  const handleStartChat = (options?: {
    readonly override?: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };
    readonly starterPrompt?: string;
  }) => {
    if (!task || masterEnvironmentId === null) return;
    const outcome = openTaskChat({
      task,
      masterEnvironmentId,
      ...(options?.override ? { override: options.override } : {}),
      ...(options?.starterPrompt !== undefined ? { starterPrompt: options.starterPrompt } : {}),
    });
    if (outcome.opened) {
      setChatPickerOpen(false);
      setChatPickerStarter(undefined);
      return;
    }
    setChatPickerStarter(options?.starterPrompt);
    setChatPickerEnvId(
      task.preferredEnvironmentId ??
        masterEnvironmentId ??
        environments[0]?.environmentId ??
        NONE_OPTION,
    );
    setChatPickerProjectId(NONE_OPTION);
    setChatPickerOpen(true);
  };

  const handleSendToBot = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const prompt = buildSendToBotTaskPrompt(task);
    const result = await newBotTopic({
      environmentId: masterEnvironmentId,
      input: prompt,
    });
    if (result._tag === "Success") {
      const launchedId = result.value.bot.activeThreadId;
      setMobileBotSelectedTopic(launchedId);
      refreshForkBotState(masterEnvironmentId);
      if (launchedId !== null) {
        navigation.dispatch(
          StackActions.push("BotTopic", {
            environmentId: String(masterEnvironmentId),
            threadId: String(launchedId),
          }),
        );
      }
    } else {
      alertCommandFailure(t("Send to Bot"), result);
    }
  };

  const handleMoveStage = async (nextStage: ForkBoardActiveStage) => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    if (task.manualNeedsYou) {
      await setManualNeedsYou({
        environmentId: masterEnvironmentId,
        input: { taskId: task.id, manualNeedsYou: false },
      });
    }
    const result = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id, stage: nextStage },
    });
    alertCommandFailure(t("Stage"), result);
  };

  const handleToggleManualNeedsYou = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const result = await setManualNeedsYou({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id, manualNeedsYou: !task.manualNeedsYou },
    });
    alertCommandFailure(t("Flag for review"), result);
  };

  const handleArchive = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const result = await archiveTask({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id },
    });
    if (result._tag === "Success") {
      navigation.goBack();
    } else {
      alertCommandFailure(t("Archive"), result);
    }
  };

  const handleDelete = () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    Dialog.alert(t("Delete task"), task.title, [
      { text: t("Cancel"), style: "cancel" },
      {
        text: t("Delete task"),
        style: "destructive",
        onPress: () => {
          void deleteTask({
            environmentId: masterEnvironmentId,
            input: { taskId: task.id },
          }).then((result) => {
            if (result._tag === "Success") navigation.goBack();
            else alertCommandFailure(t("Delete task"), result);
          });
        },
      },
    ]);
  };

  const handlePromoteOrdinary = async () => {
    if (
      !card ||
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
      navigation.dispatch(StackActions.replace("BoardTaskDetail", { cardKey: result.value.id }));
    } else {
      alertCommandFailure(t("Promote to task"), result);
    }
  };

  if (card === null) {
    const fallbackEnv = route.params.ordinaryEnvironmentId as EnvironmentId | undefined;
    const fallbackThread = route.params.ordinaryThreadId as ThreadId | undefined;
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={t("Project board")} onBack={() => navigation.goBack()} />
        <View className="flex-1 justify-center px-6">
          <EmptyState
            variant="plain"
            title={t("This thread is unavailable or offline.")}
            detail=""
            action={
              fallbackEnv && fallbackThread ? (
                <Button
                  label={t("Open thread")}
                  onPress={() => handleOpenThread(fallbackEnv, fallbackThread)}
                />
              ) : undefined
            }
          />
        </View>
      </View>
    );
  }

  const pendingActionThreads = card.linkedThreads.filter(
    (entry) =>
      entry.hasPendingApprovals || entry.hasPendingUserInput || entry.hasPendingSubagentRequest,
  );
  const statusMeta = boardCardStatusMeta(card.runStatus, t);
  const kindStyle = card.taskKind ? boardTaskKindBadgeClasses(card.taskKind) : null;
  const projectsOnPickedHost =
    chatPickerEnvId === NONE_OPTION
      ? []
      : rawProjects.filter(
          (project) =>
            project.environmentId === chatPickerEnvId &&
            !project.id.startsWith(FORK_BOT_PROJECT_ID_PREFIX),
        );

  const actions: AppBarAction[] = [];
  if (editing) {
    actions.push({
      accessibilityLabel: t("Cancel"),
      icon: "xmark",
      disabled: saving,
      onPress: cancelEditing,
    });
    actions.push({
      accessibilityLabel: t("Save"),
      icon: "checkmark",
      disabled: saving || !title.trim() || uploads.hasUploading,
      loading: saving,
      onPress: () => void handleSave(),
    });
  } else {
    if (card.primaryThreadRef) {
      actions.push({
        accessibilityLabel: t("Jump to thread"),
        icon: "arrow.up.right",
        onPress: () =>
          handleOpenThread(card.primaryThreadRef!.environmentId, card.primaryThreadRef!.threadId),
      });
    }
    if (task && canOperate) {
      actions.push({
        accessibilityLabel: t("Edit"),
        icon: "pencil",
        onPress: startEditing,
      });
    }
  }

  const menuItems: AppBarMenuItem[] = [];
  if (!editing && task && canOperate) {
    menuItems.push({
      id: "send-bot",
      title: t("Send to Bot"),
      icon: "fork.bot",
      onPress: () => void handleSendToBot(),
    });
    menuItems.push({
      id: "split-project",
      title: t("Split into tasks"),
      icon: "arrow.triangle.branch",
      onPress: () =>
        handleStartChat({
          starterPrompt: t(
            "Please read this project's codebase and split this task into 2 to 5 independent subtasks. List the proposed titles, scopes, and acceptance criteria for my confirmation first before creating board cards.",
          ),
        }),
    });
    menuItems.push({
      id: "manual-flag",
      title: task.manualNeedsYou ? t("Back to Doing") : t("Flag for review"),
      icon: "flag",
      onPress: () => void handleToggleManualNeedsYou(),
    });
    menuItems.push({
      id: "archive",
      title: t("Archive"),
      icon: "archivebox",
      onPress: () => void handleArchive(),
    });
    menuItems.push({
      id: "delete",
      title: t("Delete task"),
      icon: "trash",
      destructive: true,
      onPress: handleDelete,
    });
  }

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={card.kind === "task" ? card.code : t("Ordinary thread")}
        subtitle={card.projectLabel ?? undefined}
        onBack={() => navigation.goBack()}
        actions={actions}
        menus={
          menuItems.length > 0
            ? [{ title: t("Board actions"), icon: "ellipsis", items: menuItems }]
            : undefined
        }
      />
      <ScreenContent>
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-4 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        >
          {editing && task ? (
            <View className="gap-4">
              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">{t("Title")}</Text>
                <AppTextInput
                  value={title}
                  onChangeText={setTitle}
                  editable={!saving}
                  className="font-t3-semibold"
                />
              </View>

              <View className="flex-row flex-wrap gap-2">
                <Menu
                  actions={[
                    {
                      id: "todo",
                      title: boardLaneLabel("todo", t),
                      state: stage === "todo" ? "on" : "off",
                    },
                    {
                      id: "doing",
                      title: boardLaneLabel("doing", t),
                      state: stage === "doing" ? "on" : "off",
                    },
                    {
                      id: "done",
                      title: boardLaneLabel("done", t),
                      state: stage === "done" ? "on" : "off",
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    const v = nativeEvent.event;
                    if (v === "todo" || v === "doing" || v === "done") setStage(v);
                  }}
                >
                  <Chip
                    trailingIcon="chevron.down"
                    label={`${t("Stage")}: ${boardLaneLabel(stage, t)}`}
                  />
                </Menu>

                <Menu
                  actions={[
                    {
                      id: "high",
                      title: boardPriorityLabel("high", t),
                      state: priority === "high" ? "on" : "off",
                    },
                    {
                      id: "medium",
                      title: boardPriorityLabel("medium", t),
                      state: priority === "medium" ? "on" : "off",
                    },
                    {
                      id: "low",
                      title: boardPriorityLabel("low", t),
                      state: priority === "low" ? "on" : "off",
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    const v = nativeEvent.event;
                    if (v === "low" || v === "medium" || v === "high") setPriority(v);
                  }}
                >
                  <Chip
                    trailingIcon="chevron.down"
                    label={`${t("Priority")}: ${boardPriorityLabel(priority, t)}`}
                  />
                </Menu>

                <Menu
                  actions={[
                    {
                      id: NONE_OPTION,
                      title: t("No type"),
                      state: taskKind === NONE_OPTION ? "on" : "off",
                    },
                    ...FORK_BOARD_TASK_KINDS.map((kind) => ({
                      id: kind,
                      title: boardTaskKindLabel(kind, t),
                      state: (taskKind === kind ? "on" : "off") as "on" | "off",
                    })),
                  ]}
                  onPressAction={({ nativeEvent }) => setTaskKind(nativeEvent.event)}
                >
                  <Chip
                    icon="tag"
                    trailingIcon="chevron.down"
                    label={
                      taskKind !== NONE_OPTION &&
                      FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
                        ? boardTaskKindLabel(taskKind as ForkBoardTaskKind, t)
                        : t("No type")
                    }
                  />
                </Menu>

                <Menu
                  actions={[
                    {
                      id: NONE_OPTION,
                      title: t("Unassigned"),
                      state: projectKey === NONE_OPTION ? "on" : "off",
                    },
                    ...projects.map((p) => ({
                      id: p.projectKey,
                      title: p.label,
                      state: (projectKey === p.projectKey ? "on" : "off") as "on" | "off",
                    })),
                  ]}
                  onPressAction={({ nativeEvent }) => setProjectKey(nativeEvent.event)}
                >
                  <Chip
                    icon="folder"
                    trailingIcon="chevron.down"
                    label={
                      projectKey === NONE_OPTION
                        ? t("Unassigned")
                        : (projects.find((p) => p.projectKey === projectKey)?.label ??
                          task.projectLabel ??
                          projectKey)
                    }
                  />
                </Menu>

                {environments.length > 1 ? (
                  <Menu
                    actions={[
                      {
                        id: NONE_OPTION,
                        title: t("All hosts"),
                        state: preferredEnvId === NONE_OPTION ? "on" : "off",
                      },
                      ...environments.map((env) => ({
                        id: env.environmentId,
                        title: env.label,
                        state: (preferredEnvId === env.environmentId ? "on" : "off") as
                          | "on"
                          | "off",
                      })),
                    ]}
                    onPressAction={({ nativeEvent }) => setPreferredEnvId(nativeEvent.event)}
                  >
                    <Chip
                      icon="desktopcomputer"
                      trailingIcon="chevron.down"
                      label={
                        preferredEnvId === NONE_OPTION
                          ? t("All hosts")
                          : (environments.find((e) => e.environmentId === preferredEnvId)?.label ??
                            t("All hosts"))
                      }
                    />
                  </Menu>
                ) : null}
              </View>

              {(
                [
                  [t("Summary"), description, setDescription, 88],
                  [t("Confirmed scope"), confirmedScope, setConfirmedScope, 96],
                  [t("Original words"), rawInput, setRawInput, 88],
                  [t("Constraints and open questions"), constraints, setConstraints, 88],
                ] as const
              ).map(([label, value, setter, minHeight]) => (
                <View key={label} className="gap-1.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
                  <AppTextInput
                    multiline
                    textAlignVertical="top"
                    editable={!saving}
                    value={value}
                    onChangeText={setter}
                    className="text-sm"
                    style={{ minHeight }}
                  />
                </View>
              ))}

              <View className="gap-2">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {t("Attachments")}
                </Text>
                <BoardAttachmentPickerRow
                  disabled={saving}
                  onPickMedia={(source) => void uploads.pickMedia(source, savedAttachments.length)}
                  onPickFiles={() => void uploads.pickFiles(savedAttachments.length)}
                />
                <BoardDraftAttachmentsStrip
                  items={uploads.items}
                  onRemove={uploads.removeItem}
                  onRetry={uploads.retryItem}
                />
                <BoardSavedAttachmentsList
                  environmentId={masterEnvironmentId}
                  attachments={savedAttachments}
                  editable
                  onRemove={(attachmentId) =>
                    setSavedAttachments((prev) => prev.filter((item) => item.id !== attachmentId))
                  }
                />
              </View>
            </View>
          ) : (
            <>
              {/* Title & status badges */}
              <View className="gap-2">
                <Text className="font-t3-bold text-xl leading-snug text-foreground">
                  {card.title}
                </Text>
                <View className="flex-row flex-wrap items-center gap-2">
                  {task && canOperate ? (
                    <Menu
                      actions={[
                        {
                          id: "todo",
                          title: boardLaneLabel("todo", t),
                          state: normalizeEditableStage(task.stage) === "todo" ? "on" : "off",
                        },
                        {
                          id: "doing",
                          title: boardLaneLabel("doing", t),
                          state: normalizeEditableStage(task.stage) === "doing" ? "on" : "off",
                        },
                        {
                          id: "done",
                          title: boardLaneLabel("done", t),
                          state: normalizeEditableStage(task.stage) === "done" ? "on" : "off",
                        },
                      ]}
                      onPressAction={({ nativeEvent }) => {
                        const v = nativeEvent.event;
                        if (v === "todo" || v === "doing" || v === "done") void handleMoveStage(v);
                      }}
                    >
                      <Chip
                        size="small"
                        trailingIcon="chevron.down"
                        label={boardLaneLabel(card.lane, t)}
                      />
                    </Menu>
                  ) : (
                    <Chip size="small" label={boardLaneLabel(card.lane, t)} />
                  )}
                  {task ? <Chip size="small" label={boardPriorityLabel(task.priority, t)} /> : null}
                  {card.taskKind !== null && kindStyle !== null ? (
                    <View className={cn("rounded-full px-2.5 py-1", kindStyle.container)}>
                      <Text className={cn("font-t3-medium text-xs", kindStyle.text)}>
                        {boardTaskKindLabel(card.taskKind, t)}
                      </Text>
                    </View>
                  ) : null}
                  {statusMeta !== null ? (
                    <View className="flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1">
                      <View className={cn("size-2 rounded-full", statusMeta.dotClass)} />
                      <Text className={cn("text-xs", statusMeta.textClass)}>
                        {statusMeta.label}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Inline pending approvals & user input */}
              {pendingActionThreads.map((linked) => (
                <BoardInlinePendingActions
                  key={`${linked.environmentId}:${linked.threadId}`}
                  linkedThread={linked}
                  onOpenThread={handleOpenThread}
                />
              ))}

              {/* Primary CTA row */}
              {canOperate ? (
                <View className="flex-row flex-wrap gap-2">
                  {task ? (
                    <>
                      <Button
                        size="compact"
                        tone="primary"
                        icon="plus.bubble"
                        label={t("Start chat")}
                        onPress={() => handleStartChat()}
                      />
                      {card.lane === "review" ? (
                        <Button
                          size="compact"
                          label={t("Confirm done")}
                          onPress={() => void handleMoveStage("done")}
                        />
                      ) : null}
                      <Button
                        size="compact"
                        icon="fork.bot"
                        label={t("Send to Bot")}
                        onPress={() => void handleSendToBot()}
                      />
                    </>
                  ) : (
                    <Button
                      size="compact"
                      tone="primary"
                      icon="plus"
                      label={t("Promote to task")}
                      onPress={() => void handlePromoteOrdinary()}
                    />
                  )}
                </View>
              ) : null}

              {/* Inline host+project picker if starting chat on an unassigned task */}
              {chatPickerOpen && task ? (
                <View className="gap-3 rounded-2xl border border-primary/40 bg-grouped-card p-4">
                  <Text className="font-t3-medium text-sm text-foreground">
                    {t("Pick host and project to start chat")}
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Menu
                      actions={environments.map((env) => ({
                        id: env.environmentId,
                        title: env.label,
                        state: (chatPickerEnvId === env.environmentId ? "on" : "off") as
                          | "on"
                          | "off",
                      }))}
                      onPressAction={({ nativeEvent }) => {
                        setChatPickerEnvId(nativeEvent.event);
                        setChatPickerProjectId(NONE_OPTION);
                      }}
                    >
                      <Chip
                        icon="desktopcomputer"
                        trailingIcon="chevron.down"
                        label={
                          environments.find((e) => e.environmentId === chatPickerEnvId)?.label ??
                          t("Select a host")
                        }
                      />
                    </Menu>

                    <Menu
                      actions={projectsOnPickedHost.map((project) => ({
                        id: project.id,
                        title: project.title,
                        state: (chatPickerProjectId === project.id ? "on" : "off") as "on" | "off",
                      }))}
                      onPressAction={({ nativeEvent }) => setChatPickerProjectId(nativeEvent.event)}
                    >
                      <Chip
                        icon="folder"
                        trailingIcon="chevron.down"
                        label={
                          projectsOnPickedHost.find((p) => p.id === chatPickerProjectId)?.title ??
                          t("Select a project")
                        }
                      />
                    </Menu>
                  </View>
                  <View className="flex-row gap-2">
                    <Button
                      size="compact"
                      tone="primary"
                      label={t("Open draft chat")}
                      disabled={
                        chatPickerEnvId === NONE_OPTION || chatPickerProjectId === NONE_OPTION
                      }
                      onPress={() =>
                        handleStartChat({
                          override: {
                            environmentId: chatPickerEnvId as EnvironmentId,
                            projectId: chatPickerProjectId as ProjectId,
                          },
                          ...(chatPickerStarter !== undefined
                            ? { starterPrompt: chatPickerStarter }
                            : {}),
                        })
                      }
                    />
                    <Button
                      size="compact"
                      tone="text"
                      label={t("Cancel")}
                      onPress={() => setChatPickerOpen(false)}
                    />
                  </View>
                </View>
              ) : null}

              {/* Readable Markdown detail sections */}
              {task ? (
                <View className="gap-3">
                  {task.description.trim().length > 0 ? (
                    <View className="gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card p-3.5">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        {t("Summary")}
                      </Text>
                      <SelectableMarkdownText
                        markdown={task.description}
                        textStyle={markdownStyles.nativeTextStyle}
                      />
                    </View>
                  ) : null}
                  {task.confirmedScope.trim().length > 0 ? (
                    <View className="gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card p-3.5">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        {t("Confirmed scope")}
                      </Text>
                      <SelectableMarkdownText
                        markdown={task.confirmedScope}
                        textStyle={markdownStyles.nativeTextStyle}
                      />
                    </View>
                  ) : null}
                  {task.rawInput.trim().length > 0 &&
                  task.rawInput.trim() !== task.title.trim() &&
                  task.rawInput.trim() !== task.description.trim() ? (
                    <View className="gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card p-3.5">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        {t("Original words")}
                      </Text>
                      <SelectableMarkdownText
                        markdown={task.rawInput}
                        textStyle={markdownStyles.nativeTextStyle}
                      />
                    </View>
                  ) : null}
                  {task.constraints.trim().length > 0 ? (
                    <View className="gap-1.5 rounded-2xl border border-border-subtle bg-grouped-card p-3.5">
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        {t("Constraints and open questions")}
                      </Text>
                      <SelectableMarkdownText
                        markdown={task.constraints}
                        textStyle={markdownStyles.nativeTextStyle}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}

              {/* Attachments */}
              {task && (task.attachments?.length ?? 0) > 0 ? (
                <View className="gap-2">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {t("Attachments")} ({task.attachments!.length})
                  </Text>
                  <BoardSavedAttachmentsList
                    environmentId={masterEnvironmentId}
                    attachments={task.attachments!}
                  />
                </View>
              ) : null}

              {/* Acceptance checklist */}
              {task ? (
                <View className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3.5">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {t("Acceptance criteria")}
                    {task.acceptance.length > 0
                      ? ` (${task.acceptance.filter((item) => item.done).length}/${task.acceptance.length})`
                      : ""}
                  </Text>
                  {task.acceptance.map((item) => (
                    <View key={item.id} className="flex-row items-start gap-2.5 py-1">
                      <Pressable
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: item.done }}
                        disabled={!canOperate}
                        hitSlop={8}
                        onPress={() =>
                          void updateAcceptance(
                            task.acceptance.map((entry) =>
                              entry.id === item.id ? { ...entry, done: !entry.done } : entry,
                            ),
                          )
                        }
                      >
                        <SymbolView
                          name={item.done ? "checkmark.circle.fill" : "circle"}
                          size={20}
                          tintColorClassName={item.done ? "accent-primary" : "accent-icon-muted"}
                        />
                      </Pressable>
                      <Text
                        className={cn(
                          "min-w-0 flex-1 text-sm leading-snug",
                          item.done ? "text-foreground-muted line-through" : "text-foreground",
                        )}
                      >
                        {item.text}
                      </Text>
                      {canOperate ? (
                        <Pressable
                          accessibilityRole="button"
                          hitSlop={8}
                          onPress={() =>
                            void updateAcceptance(
                              task.acceptance.filter((entry) => entry.id !== item.id),
                            )
                          }
                        >
                          <SymbolView
                            name="xmark"
                            size={14}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                  {canOperate ? (
                    <View className="mt-1 flex-row items-center gap-2">
                      <AppTextInput
                        value={newAcceptanceText}
                        onChangeText={setNewAcceptanceText}
                        placeholder={t("Add acceptance item")}
                        returnKeyType="done"
                        onSubmitEditing={() => {
                          const trimmed = newAcceptanceText.trim();
                          if (!trimmed) return;
                          setNewAcceptanceText("");
                          void updateAcceptance([
                            ...task.acceptance,
                            { id: nextAcId(), text: trimmed, done: false },
                          ]);
                        }}
                        className="min-h-11 flex-1 rounded-xl px-3 py-2 text-sm"
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("Add acceptance item")}
                        disabled={!newAcceptanceText.trim()}
                        hitSlop={8}
                        onPress={() => {
                          const trimmed = newAcceptanceText.trim();
                          if (!trimmed) return;
                          setNewAcceptanceText("");
                          void updateAcceptance([
                            ...task.acceptance,
                            { id: nextAcId(), text: trimmed, done: false },
                          ]);
                        }}
                        className={cn(
                          "size-11 items-center justify-center rounded-xl bg-subtle active:opacity-70",
                          !newAcceptanceText.trim() && "opacity-40",
                        )}
                      >
                        <SymbolView name="plus" size={18} tintColorClassName="accent-primary" />
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {/* Linked threads */}
              {card.linkedThreads.length === 0 ? (
                <View className="gap-1.5">
                  <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
                    {t("Open thread")} (0)
                  </Text>
                  <Text className="px-2 text-xs text-foreground-muted">
                    {t("No linked threads yet")}
                  </Text>
                </View>
              ) : (
                <ListSection title={`${t("Open thread")} (${card.linkedThreads.length})`}>
                  {card.linkedThreads.map((linked, index) => (
                    <View
                      key={`${linked.environmentId}:${linked.threadId}`}
                      className={cn(
                        "flex-row items-center bg-grouped-card",
                        index > 0 && "border-t border-border-subtle",
                      )}
                    >
                      <RowPressable
                        accessibilityRole="button"
                        onPress={() => handleOpenThread(linked.environmentId, linked.threadId)}
                        className="min-w-0 flex-1 bg-grouped-card"
                      >
                        <ListRowLayout
                          label={linked.title}
                          description={
                            linked.model
                              ? `${linked.environmentShortLabel} · ${linked.model}`
                              : linked.environmentShortLabel
                          }
                          accessory={
                            <SymbolView
                              name="arrow.up.right"
                              size={14}
                              tintColorClassName="accent-icon-muted"
                            />
                          }
                        />
                      </RowPressable>
                      {task && canOperate ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("Unlink thread")}
                          hitSlop={8}
                          onPress={() => {
                            if (masterEnvironmentId === null) return;
                            void unlinkThread({
                              environmentId: masterEnvironmentId,
                              input: {
                                taskId: task.id,
                                environmentId: linked.environmentId,
                                threadId: linked.threadId,
                              },
                            });
                          }}
                          className="pr-3.5 py-2 active:opacity-70"
                        >
                          <SymbolView
                            name="xmark"
                            size={15}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </ListSection>
              )}
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
