// fork: slide-over right detail drawer for board tasks and ordinary threads (Markdown read/edit view, Start chat draft link, review actions, cross-env threads).
import type {
  BoardCard,
  BoardEnvironmentInfo,
  BoardProjectInfo,
} from "@t3tools/client-runtime/fork/board/boardProjection";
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
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCheckIcon,
  FileTextIcon,
  FlagIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SplitIcon,
  Trash2Icon,
  UnlinkIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ComposerAttachInput } from "../../components/chat/ComposerAttachmentStrip";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../components/ui/sheet";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { BoardInlinePendingActions } from "./BoardInlinePendingActions";
import {
  BoardDraftAttachments,
  BoardSavedAttachments,
  extractClipboardAttachmentFiles,
  useBoardAttachmentUploads,
} from "./BoardAttachments";
import { BoardProjectBadge, type BoardProjectVisual } from "./BoardProjectBadge";
import { BoardTaskKindBadge, boardTaskKindLabel } from "./BoardTaskKindBadge";
import { ForkBoardMiniChat } from "./ForkBoardMiniChat";
import { useOpenBoardTaskChat } from "./boardDraftLinkStore";
import { forkBoardCommands, refreshForkBotState, useBoardUiStore } from "./boardStore";

const NONE_OPTION = "__none__";
const MAX_BOT_TOPIC_TITLE_LEN = 200;
const MAX_BOT_INITIAL_MESSAGE_LEN = 20_000;
let clientIdCounter = 0;

function nextClientId(prefix: string): string {
  clientIdCounter += 1;
  return `${prefix}:${Date.now().toString(36)}-${clientIdCounter}`;
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function normalizeEditableStage(stage: ForkBoardTask["stage"] | undefined): ForkBoardActiveStage {
  if (stage === "doing" || stage === "done") return stage;
  return "todo";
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

function linkedThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}:${threadId}`;
}

function defaultDrawerThreadKey(card: BoardCard | null): string | null {
  if (card === null) return null;
  if (card.primaryThreadRef !== null) {
    return linkedThreadKey(card.primaryThreadRef.environmentId, card.primaryThreadRef.threadId);
  }
  const first = card.linkedThreads[0];
  return first ? linkedThreadKey(first.environmentId, first.threadId) : null;
}

type DrawerViewMode = "chat" | "details";

interface BoardDetailDrawerProps {
  readonly card: BoardCard | null;
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly environments: ReadonlyArray<BoardEnvironmentInfo>;
  readonly projects: ReadonlyArray<BoardProjectInfo>;
  readonly projectVisualsByKey: ReadonlyMap<string, BoardProjectVisual>;
  readonly canOperate: boolean;
  readonly onClose: () => void;
  readonly onArchiveTask: (taskId: string) => Promise<boolean>;
  readonly onJumpToThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onOpenMasterBot: () => void;
  readonly onPromoted: (taskId: string) => void;
  readonly onRetryEnrichment?: ((card: BoardCard) => void) | undefined;
}

export function BoardDetailDrawer({
  card,
  masterEnvironmentId,
  environments,
  projects,
  projectVisualsByKey,
  canOperate,
  onClose,
  onArchiveTask,
  onJumpToThread,
  onOpenMasterBot,
  onPromoted,
  onRetryEnrichment,
}: BoardDetailDrawerProps) {
  const t = useT();
  const rawProjects = useProjects();
  const providersByEnv = useEnvironmentProviders();
  const { openTaskChat } = useOpenBoardTaskChat();
  const editUploads = useBoardAttachmentUploads(masterEnvironmentId);
  const editFileInputRef = useRef<HTMLInputElement>(null);

  const updateTask = useAtomCommand(forkBoardCommands.updateTask, { reportFailure: false });
  const moveStage = useAtomCommand(forkBoardCommands.moveStage, { reportFailure: false });
  const deleteTask = useAtomCommand(forkBoardCommands.deleteTask, { reportFailure: false });
  const unlinkThread = useAtomCommand(forkBoardCommands.unlinkThread, { reportFailure: false });
  const promoteThread = useAtomCommand(forkBoardCommands.promoteThread, { reportFailure: false });
  const setManualNeedsYou = useAtomCommand(forkBoardCommands.setManualNeedsYou, {
    reportFailure: false,
  });
  const newBotTopic = useAtomCommand(forkBoardCommands.newBotTopic, { reportFailure: false });

  const task = card?.task ?? null;
  const loadedCardKey = task?.id ?? card?.key ?? "__closed__";
  const loadedTaskUpdatedAt = task?.updatedAt ?? "";
  const initialThreadKey = defaultDrawerThreadKey(card);

  const [syncedCardKey, setSyncedCardKey] = useState(loadedCardKey);
  const [syncedTaskUpdatedAt, setSyncedTaskUpdatedAt] = useState(loadedTaskUpdatedAt);
  const [viewMode, setViewMode] = useState<DrawerViewMode>(
    initialThreadKey !== null ? "chat" : "details",
  );
  const [selectedThreadKey, setSelectedThreadKey] = useState<string | null>(initialThreadKey);
  const [editing, setEditing] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [title, setTitle] = useState(task?.title ?? card?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? card?.description ?? "");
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
  const [acceptance, setAcceptance] = useState<ReadonlyArray<ForkBoardAcceptanceItem>>(
    task?.acceptance ?? [],
  );
  const [savedAttachments, setSavedAttachments] = useState<ReadonlyArray<ForkBoardAttachment>>(
    task?.attachments ?? [],
  );
  const [newAcceptanceText, setNewAcceptanceText] = useState("");
  const [manualReasonDraft, setManualReasonDraft] = useState(task?.manualNeedsYouReason ?? "");
  const [manualFlagOpen, setManualFlagOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [chatPickerOpen, setChatPickerOpen] = useState(false);
  const [chatPickerStarterPrompt, setChatPickerStarterPrompt] = useState<string | undefined>(
    undefined,
  );
  const [chatPickerEnvId, setChatPickerEnvId] = useState<string>(
    task?.preferredEnvironmentId ?? environments[0]?.environmentId ?? NONE_OPTION,
  );
  const [chatPickerProjectId, setChatPickerProjectId] = useState<string>(NONE_OPTION);
  const [openingChat, setOpeningChat] = useState(false);

  if (loadedCardKey !== syncedCardKey) {
    setSyncedCardKey(loadedCardKey);
    setSyncedTaskUpdatedAt(loadedTaskUpdatedAt);
    setViewMode(initialThreadKey !== null ? "chat" : "details");
    setSelectedThreadKey(initialThreadKey);
    setEditing(false);
    setFormDirty(false);
    setTitle(task?.title ?? card?.title ?? "");
    setDescription(task?.description ?? card?.description ?? "");
    setStage(normalizeEditableStage(task?.stage));
    setPriority(task?.priority ?? "medium");
    setTaskKind(task?.taskKind ?? NONE_OPTION);
    setProjectKey(task?.projectKey ?? NONE_OPTION);
    setPreferredEnvId(task?.preferredEnvironmentId ?? NONE_OPTION);
    setRawInput(task?.rawInput ?? "");
    setConfirmedScope(task?.confirmedScope ?? "");
    setConstraints(task?.constraints ?? "");
    setAcceptance(task?.acceptance ?? []);
    setSavedAttachments(task?.attachments ?? []);
    setNewAcceptanceText("");
    setManualReasonDraft(task?.manualNeedsYouReason ?? "");
    setManualFlagOpen(false);
    setChatPickerOpen(false);
    setChatPickerStarterPrompt(undefined);
    setChatPickerEnvId(
      task?.preferredEnvironmentId ??
        masterEnvironmentId ??
        environments[0]?.environmentId ??
        NONE_OPTION,
    );
    setChatPickerProjectId(NONE_OPTION);
  } else if (loadedTaskUpdatedAt !== syncedTaskUpdatedAt) {
    setSyncedTaskUpdatedAt(loadedTaskUpdatedAt);
    if (!formDirty && task !== null) {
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
      setAcceptance(task.acceptance);
      setSavedAttachments(task.attachments ?? []);
      if (manualReasonDraft.length === 0) {
        setManualReasonDraft(task.manualNeedsYouReason ?? "");
      }
    }
  }

  const clearEditUploadsRef = useRef(editUploads.clearAttachments);
  const previousCardKeyRef = useRef(loadedCardKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest cleanup handle for card switch reset
  useEffect(() => {
    clearEditUploadsRef.current = editUploads.clearAttachments;
  }, [editUploads.clearAttachments]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revokes and deletes unsaved pending uploads when switching cards
  useEffect(() => {
    if (previousCardKeyRef.current !== loadedCardKey) {
      previousCardKeyRef.current = loadedCardKey;
      clearEditUploadsRef.current();
    }
  }, [loadedCardKey]);

  const pendingActionThreads = (card?.linkedThreads ?? []).filter(
    (entry) =>
      entry.hasPendingApprovals || entry.hasPendingUserInput || entry.hasPendingSubagentRequest,
  );

  const projectsOnPickedHost =
    chatPickerEnvId === NONE_OPTION
      ? []
      : rawProjects.filter(
          (project) =>
            project.environmentId === chatPickerEnvId &&
            !project.id.startsWith(FORK_BOT_PROJECT_ID_PREFIX),
        );

  const handleSaveTask = async (overrideAcceptance?: ReadonlyArray<ForkBoardAcceptanceItem>) => {
    if (!task || masterEnvironmentId === null || !canOperate || saving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    if (overrideAcceptance === undefined && editUploads.hasUploading) {
      toastManager.add({ type: "info", title: t("Wait for attachments to finish uploading") });
      return;
    }
    if (overrideAcceptance === undefined && editUploads.hasFailed) {
      toastManager.add({
        type: "warning",
        title: t("Some attachments failed to upload. Retry or remove them before saving."),
      });
      return;
    }
    setSaving(true);
    let nextProjectKey: string | null = null;
    let nextProjectLabel: string | null = null;
    if (projectKey !== NONE_OPTION) {
      const chosenProject = projects.find((entry) => entry.projectKey === projectKey) ?? null;
      if (chosenProject !== null) {
        nextProjectKey = chosenProject.projectKey;
        nextProjectLabel = chosenProject.label;
      } else {
        // Preserve unknown/offline or MCP-assigned project identifiers instead of wiping them to null.
        nextProjectKey = projectKey;
        nextProjectLabel = task.projectKey === projectKey ? task.projectLabel : projectKey;
      }
    }
    const chosenEnv = preferredEnvId === NONE_OPTION ? null : (preferredEnvId as EnvironmentId);
    const nextTaskKind: ForkBoardTaskKind | null =
      taskKind !== NONE_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
        ? (taskKind as ForkBoardTaskKind)
        : null;
    const nextAttachments =
      overrideAcceptance === undefined
        ? [...savedAttachments, ...editUploads.toReadyAttachments()]
        : undefined;

    const updateResult = await updateTask({
      environmentId: masterEnvironmentId,
      input: {
        taskId: task.id,
        title: trimmedTitle,
        description: description.trim(),
        priority,
        taskKind: nextTaskKind,
        projectKey: nextProjectKey,
        projectLabel: nextProjectLabel,
        preferredEnvironmentId: chosenEnv,
        rawInput,
        confirmedScope,
        constraints,
        acceptance: overrideAcceptance ?? acceptance,
        ...(nextAttachments !== undefined ? { attachments: nextAttachments } : {}),
      },
    });
    if (updateResult._tag !== "Success") {
      setSaving(false);
      toastCommandFailure(updateResult);
      return;
    }
    if (normalizeEditableStage(task.stage) !== stage) {
      const stageResult = await moveStage({
        environmentId: masterEnvironmentId,
        input: { taskId: task.id, stage },
      });
      if (stageResult._tag !== "Success") {
        setSaving(false);
        toastCommandFailure(stageResult);
        return;
      }
    }
    setFormDirty(false);
    if (overrideAcceptance === undefined) {
      editUploads.clearAttachments({ keepUploadedOnServer: true });
      setEditing(false);
      toastManager.add({ type: "success", title: t("Saved") });
    }
    setSaving(false);
  };

  const handleCancelEdit = () => {
    if (task !== null) {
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
      setAcceptance(task.acceptance);
      setSavedAttachments(task.attachments ?? []);
    }
    editUploads.clearAttachments();
    setFormDirty(false);
    setEditing(false);
  };

  const handleEditPaste = (event: ClipboardEvent<HTMLElement>) => {
    if (!editing || !canOperate) return;
    const extracted = extractClipboardAttachmentFiles(event.clipboardData);
    if (extracted.files.length === 0) return;
    if (extracted.preventDefault) {
      event.preventDefault();
    }
    setFormDirty(true);
    void editUploads.addFiles(extracted.files, savedAttachments.length);
  };

  const handleEditDrop = (event: DragEvent<HTMLElement>) => {
    if (!editing || !canOperate) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    setFormDirty(true);
    void editUploads.addFiles(files, savedAttachments.length);
  };

  const handleToggleAcceptance = (itemId: string, done: boolean) => {
    const next = acceptance.map((item) => (item.id === itemId ? { ...item, done } : item));
    setAcceptance(next);
    void handleSaveTask(next);
  };

  const handleAddAcceptance = () => {
    const trimmed = newAcceptanceText.trim();
    if (!trimmed) return;
    const next: ReadonlyArray<ForkBoardAcceptanceItem> = [
      ...acceptance,
      { id: nextClientId("ac"), text: trimmed, done: false },
    ];
    setAcceptance(next);
    setNewAcceptanceText("");
    void handleSaveTask(next);
  };

  const handleRemoveAcceptance = (itemId: string) => {
    const next = acceptance.filter((item) => item.id !== itemId);
    setAcceptance(next);
    void handleSaveTask(next);
  };

  const handleToggleManualNeedsYou = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const nextFlag = !task.manualNeedsYou;
    const result = await setManualNeedsYou({
      environmentId: masterEnvironmentId,
      input: {
        taskId: task.id,
        manualNeedsYou: nextFlag,
        reason: nextFlag ? manualReasonDraft.trim() || null : null,
      },
    });
    if (result._tag === "Success") {
      setManualFlagOpen(false);
    } else {
      toastCommandFailure(result);
    }
  };

  const handleConfirmDone = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const result = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id, stage: "done" },
    });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Marked as done") });
    } else {
      toastCommandFailure(result);
    }
  };

  const handleReturnToDoing = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    if (task.manualNeedsYou) {
      const clearResult = await setManualNeedsYou({
        environmentId: masterEnvironmentId,
        input: { taskId: task.id, manualNeedsYou: false },
      });
      if (clearResult._tag !== "Success") {
        toastCommandFailure(clearResult);
        return;
      }
    }
    const result = await moveStage({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id, stage: "doing" },
    });
    if (result._tag !== "Success") {
      toastCommandFailure(result);
    }
  };

  const handleArchive = async () => {
    if (task && (await onArchiveTask(task.id))) onClose();
  };

  const handleDelete = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const result = await deleteTask({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id },
    });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Task deleted") });
      onClose();
    } else {
      toastCommandFailure(result);
    }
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
      toastManager.add({ type: "success", title: t("Task promoted to board") });
      onPromoted(result.value.id);
    } else {
      toastCommandFailure(result);
    }
  };

  const handleUnlink = async (envId: EnvironmentId, threadId: ThreadId) => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const result = await unlinkThread({
      environmentId: masterEnvironmentId,
      input: { taskId: task.id, environmentId: envId, threadId },
    });
    if (result._tag !== "Success") {
      toastCommandFailure(result);
    }
  };

  const handleStartChat = async (options?: {
    readonly override?: {
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    };
    readonly starterPrompt?: string;
  }) => {
    if (!task || masterEnvironmentId === null || openingChat) return;
    setOpeningChat(true);
    const outcome = await openTaskChat({
      task,
      masterEnvironmentId,
      ...(options?.override ? { override: options.override } : {}),
      ...(options?.starterPrompt !== undefined ? { starterPrompt: options.starterPrompt } : {}),
    });
    setOpeningChat(false);
    if (outcome.opened) {
      setChatPickerOpen(false);
      setChatPickerStarterPrompt(undefined);
      onClose();
      return;
    }
    if (outcome.reason === "missing_project") {
      setChatPickerStarterPrompt(options?.starterPrompt);
      setChatPickerOpen(true);
      return;
    }
    toastManager.add({ type: "error", title: t("Could not open draft chat") });
  };

  const handleSplitInProject = () => {
    void handleStartChat({
      starterPrompt: t(
        "Please read this project's codebase and split this task into 2 to 5 independent subtasks. List the proposed titles, scopes, and acceptance criteria for my confirmation first before creating board cards.",
      ),
    });
  };

  const handleSendToMasterBot = async () => {
    if (!task || masterEnvironmentId === null || !canOperate) return;
    const specLines = [
      `请帮我协调看板任务 ${task.code}「${task.title}」。`,
      task.description ? `摘要：${task.description}` : "",
      task.rawInput ? `原话：${task.rawInput}` : "",
      task.confirmedScope ? `已确认：${task.confirmedScope}` : "",
      task.constraints ? `约束与未决：${task.constraints}` : "",
      task.acceptance.length > 0
        ? `验收标准：\n${task.acceptance.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`).join("\n")}`
        : "",
      `任务 ID：${task.id}。`,
    ].filter(Boolean);

    const result = await newBotTopic({
      environmentId: masterEnvironmentId,
      input: {
        title: truncateText(`${task.code} ${task.title}`, MAX_BOT_TOPIC_TITLE_LEN),
        initialMessage: truncateText(specLines.join("\n\n"), MAX_BOT_INITIAL_MESSAGE_LEN),
      },
    });
    if (result._tag === "Success") {
      useBoardUiStore.getState().setBotSelectedTopicId(result.value.bot.activeThreadId);
      refreshForkBotState(masterEnvironmentId);
      onClose();
      onOpenMasterBot();
    } else {
      toastCommandFailure(result);
    }
  };

  const stageLabel =
    stage === "todo"
      ? t("To do", undefined, "board")
      : stage === "doing"
        ? t("Doing", undefined, "board")
        : t("Done", undefined, "board");
  const priorityLabel =
    priority === "high" ? t("High") : priority === "low" ? t("Low") : t("Medium");
  const taskKindLabel =
    taskKind !== NONE_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
      ? boardTaskKindLabel(taskKind as ForkBoardTaskKind, t)
      : t("No type");
  const cardProjectVisual =
    card?.projectKey !== null && card?.projectKey !== undefined
      ? (projectVisualsByKey.get(card.projectKey) ?? null)
      : null;
  const knownProject =
    projectKey === NONE_OPTION
      ? null
      : (projects.find((project) => project.projectKey === projectKey) ?? null);
  const preservedProjectOption =
    projectKey !== NONE_OPTION && knownProject === null
      ? {
          projectKey,
          label: task?.projectKey === projectKey ? (task.projectLabel ?? projectKey) : projectKey,
        }
      : null;
  const projectLabelText =
    projectKey === NONE_OPTION
      ? t("Unassigned")
      : (knownProject?.label ?? preservedProjectOption?.label ?? t("Unassigned"));
  const preferredEnvLabel =
    preferredEnvId === NONE_OPTION
      ? t("All hosts")
      : (environments.find((env) => env.environmentId === preferredEnvId)?.label ?? t("All hosts"));
  const pickerEnvLabel =
    chatPickerEnvId === NONE_OPTION
      ? t("Select a host")
      : (environments.find((env) => env.environmentId === chatPickerEnvId)?.label ??
        t("Select a host"));
  const pickerProjectLabel =
    chatPickerProjectId === NONE_OPTION
      ? t("Select a project")
      : (projectsOnPickedHost.find((project) => project.id === chatPickerProjectId)?.title ??
        t("Select a project"));

  const isFormalAwaitingConfirmation =
    task !== null &&
    card?.lane === "review" &&
    !task.manualNeedsYou &&
    pendingActionThreads.length === 0;

  const taskAttachments = task?.attachments ?? [];
  const hasReadableDetails =
    task !== null &&
    (task.description.trim().length > 0 ||
      task.confirmedScope.trim().length > 0 ||
      (task.rawInput.trim().length > 0 &&
        task.rawInput.trim() !== task.title.trim() &&
        task.rawInput.trim() !== task.description.trim()) ||
      task.constraints.trim().length > 0 ||
      taskAttachments.length > 0);

  const linkedThreads = card?.linkedThreads ?? [];
  const activeLinkedThread =
    linkedThreads.find(
      (entry) => linkedThreadKey(entry.environmentId, entry.threadId) === selectedThreadKey,
    ) ??
    (card?.primaryThreadRef
      ? (linkedThreads.find(
          (entry) =>
            entry.environmentId === card.primaryThreadRef?.environmentId &&
            entry.threadId === card.primaryThreadRef?.threadId,
        ) ?? null)
      : null) ??
    linkedThreads[0] ??
    null;

  const activeThreadRef =
    activeLinkedThread !== null
      ? { environmentId: activeLinkedThread.environmentId, threadId: activeLinkedThread.threadId }
      : (card?.primaryThreadRef ?? null);

  const effectiveViewMode: DrawerViewMode =
    activeThreadRef !== null && (card?.kind === "ordinary" || viewMode === "chat")
      ? "chat"
      : "details";

  const jumpThreadRef =
    activeThreadRef ??
    (task?.sourceEnvironmentId && task?.sourceThreadId
      ? { environmentId: task.sourceEnvironmentId, threadId: task.sourceThreadId }
      : null);

  const activeThreadOptionLabel =
    activeLinkedThread !== null
      ? `${activeLinkedThread.environmentShortLabel} · ${activeLinkedThread.title}`
      : "";

  return (
    <Sheet
      open={card !== null}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Ignore held Escape repeats after dismissing a nested composer popup.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        onClose();
      }}
    >
      <SheetPopup
        side="right"
        showCloseButton={false}
        className="w-[min(92vw,52rem)] max-w-[52rem] wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))]"
      >
        {card !== null ? (
          <>
            <SheetHeader className="sr-only">
              <SheetTitle>{card.title}</SheetTitle>
            </SheetHeader>

            {/* Fixed top header with mode switcher and pinned top-right full-page jump button */}
            <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background/95 px-4">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {card.kind === "task" ? (
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    {card.code}
                  </span>
                ) : (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                    {t("Ordinary thread")}
                  </span>
                )}
                <h2 className="min-w-0 truncate text-sm font-medium text-foreground">
                  {card.title}
                </h2>
                {effectiveViewMode === "chat" || task === null ? (
                  <>
                    {card.taskKind !== null ? <BoardTaskKindBadge kind={card.taskKind} /> : null}
                    {card.projectLabel ? (
                      <div className="hidden max-w-44 shrink-0 md:inline-flex">
                        <BoardProjectBadge
                          projectLabel={card.projectLabel}
                          visual={cardProjectVisual}
                        />
                      </div>
                    ) : null}
                  </>
                ) : null}
                {card.hostShortLabels.length > 0 ? (
                  <span className="hidden shrink-0 font-mono text-2xs text-muted-foreground lg:inline">
                    {card.hostShortLabels.join(", ")}
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {task !== null && activeThreadRef !== null ? (
                  <div
                    role="tablist"
                    className="flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={effectiveViewMode === "chat"}
                      onClick={() => setViewMode("chat")}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium transition-colors",
                        effectiveViewMode === "chat"
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <MessageSquareIcon className="size-3" />
                      {t("Chat", undefined, "board")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={effectiveViewMode === "details"}
                      onClick={() => setViewMode("details")}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium transition-colors",
                        effectiveViewMode === "details"
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <FileTextIcon className="size-3" />
                      {t("Details")}
                    </button>
                  </div>
                ) : null}

                {card.kind === "ordinary" && canOperate ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => void handlePromoteOrdinary()}
                      />
                    }
                    label={t("Promote to task")}
                  >
                    <PlusIcon className="size-3.5" />
                    <span className="hidden sm:inline">{t("Promote to task")}</span>
                  </SharedTooltipTrigger>
                ) : null}

                {task !== null && card.lane === "review" && canOperate ? (
                  <Button size="xs" onClick={() => void handleConfirmDone()}>
                    <CheckCheckIcon className="size-3.5" />
                    <span>{t("Confirm done")}</span>
                  </Button>
                ) : null}

                {jumpThreadRef !== null ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          onJumpToThread(jumpThreadRef.environmentId, jumpThreadRef.threadId)
                        }
                      />
                    }
                    label={t("Open full workspace page with files, diff, terminal, and preview")}
                  >
                    <ArrowUpRightIcon className="size-3.5" />
                    <span>{t("Open full page")}</span>
                  </SharedTooltipTrigger>
                ) : null}

                <Button aria-label={t("Close")} size="icon-xs" variant="ghost" onClick={onClose}>
                  <XIcon className="size-4" />
                </Button>
              </div>
            </div>

            {effectiveViewMode === "chat" && activeThreadRef !== null ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {linkedThreads.length > 1 ? (
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-4 py-1.5">
                    <span className="text-2xs text-muted-foreground">{t("Linked threads")}</span>
                    <Select
                      value={
                        activeLinkedThread
                          ? linkedThreadKey(
                              activeLinkedThread.environmentId,
                              activeLinkedThread.threadId,
                            )
                          : ""
                      }
                      onValueChange={(value) => {
                        if (value) setSelectedThreadKey(value);
                      }}
                    >
                      <SelectTrigger size="compact" variant="ghost">
                        <SelectValue>{activeThreadOptionLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {linkedThreads.map((entry) => {
                          const key = linkedThreadKey(entry.environmentId, entry.threadId);
                          return (
                            <SelectItem key={key} value={key}>
                              {entry.environmentShortLabel} · {entry.title}
                            </SelectItem>
                          );
                        })}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}

                {task?.manualNeedsYou ? (
                  <div className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/25 bg-warning/5 px-4 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-medium text-warning">
                        {t("Waiting for your decision")}
                      </span>
                      {task.manualNeedsYouReason ? (
                        <span className="truncate text-muted-foreground">
                          {task.manualNeedsYouReason}
                        </span>
                      ) : null}
                    </div>
                    {canOperate ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void handleToggleManualNeedsYou()}
                      >
                        {t("Back to Doing")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                <ForkBoardMiniChat
                  environmentId={activeThreadRef.environmentId}
                  threadId={activeThreadRef.threadId}
                  onJumpToThread={onJumpToThread}
                />
              </div>
            ) : (
              <>
                <div data-slot="sheet-panel" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                  <div className="flex flex-col gap-5 pb-4">
                    {/* Task details metadata & primary actions bar */}
                    {task !== null ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-3">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {card.taskKind !== null ? (
                            <BoardTaskKindBadge kind={card.taskKind} size="sm" />
                          ) : null}
                          {card.projectLabel ? (
                            <BoardProjectBadge
                              projectLabel={card.projectLabel}
                              visual={cardProjectVisual}
                              size="sm"
                            />
                          ) : null}
                          <span>{stageLabel}</span>
                          <span aria-hidden>·</span>
                          <span>{priorityLabel}</span>
                        </div>

                        {canOperate ? (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <SharedTooltipTrigger
                              render={
                                <Button
                                  size="xs"
                                  disabled={openingChat}
                                  onClick={() => void handleStartChat()}
                                />
                              }
                              label={t(
                                "Open a draft chat in the project with this task attached. Nothing is sent automatically.",
                              )}
                            >
                              <MessageSquarePlusIcon className="size-3.5" />
                              {t("Start chat")}
                            </SharedTooltipTrigger>
                            {normalizeEditableStage(task.stage) === "todo" ? (
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={openingChat}
                                    onClick={handleSplitInProject}
                                  />
                                }
                                label={t(
                                  "Open a draft chat in the project so the project agent can inspect code and propose subtasks for confirmation.",
                                )}
                              >
                                <SplitIcon className="size-3" />
                                {t("Split into tasks")}
                              </SharedTooltipTrigger>
                            ) : null}
                            <Button
                              size="xs"
                              variant={editing ? "secondary" : "outline"}
                              onClick={() => (editing ? handleCancelEdit() : setEditing(true))}
                            >
                              <PencilIcon className="size-3" />
                              {editing ? t("Cancel") : t("Edit")}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Inline project/host picker when Start chat needs a project */}
                    {task !== null && card.enrichmentStatus?.state === "pending" ? (
                      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                        <span
                          className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
                          aria-hidden
                        />
                        <span>{t("Organizing this task in the background…")}</span>
                      </div>
                    ) : null}

                    {task !== null && card.enrichmentStatus?.state === "failed" ? (
                      <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="font-medium text-destructive">
                            {t("Auto-organize failed")}
                          </span>
                          {card.enrichmentStatus.error ? (
                            <span className="break-words text-muted-foreground">
                              {card.enrichmentStatus.error}
                            </span>
                          ) : null}
                        </div>
                        {canOperate && onRetryEnrichment ? (
                          <div className="flex shrink-0 items-center">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => onRetryEnrichment(card)}
                            >
                              <RotateCcwIcon className="size-3" />
                              {t("Retry organize")}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {task !== null && chatPickerOpen ? (
                      <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-card/80 p-3">
                        <span className="text-xs font-medium text-foreground">
                          {t("Pick host and project to start chat")}
                        </span>
                        <div className="grid grid-cols-2 gap-2">
                          <Select
                            value={chatPickerEnvId}
                            onValueChange={(value) => {
                              setChatPickerEnvId(value ?? NONE_OPTION);
                              setChatPickerProjectId(NONE_OPTION);
                            }}
                          >
                            <SelectTrigger size="compact">
                              <SelectValue>{pickerEnvLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {environments.map((env) => (
                                <SelectItem key={env.environmentId} value={env.environmentId}>
                                  {env.label}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>

                          <Select
                            value={chatPickerProjectId}
                            onValueChange={(value) => setChatPickerProjectId(value ?? NONE_OPTION)}
                          >
                            <SelectTrigger size="compact">
                              <SelectValue>{pickerProjectLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {projectsOnPickedHost.map((project) => (
                                <SelectItem key={project.id} value={project.id}>
                                  {project.title}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                        <div className="flex justify-end gap-1.5">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setChatPickerOpen(false)}
                          >
                            {t("Cancel")}
                          </Button>
                          <Button
                            size="xs"
                            disabled={
                              openingChat ||
                              chatPickerEnvId === NONE_OPTION ||
                              chatPickerProjectId === NONE_OPTION
                            }
                            onClick={() =>
                              void handleStartChat({
                                override: {
                                  environmentId: chatPickerEnvId as EnvironmentId,
                                  projectId: chatPickerProjectId as ProjectId,
                                },
                                ...(chatPickerStarterPrompt !== undefined
                                  ? { starterPrompt: chatPickerStarterPrompt }
                                  : {}),
                              })
                            }
                          >
                            <MessageSquarePlusIcon className="size-3.5" />
                            {t("Open draft chat")}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {/* Inline live approvals / questions / subagent waits */}
                    {pendingActionThreads.map((entry) => (
                      <BoardInlinePendingActions
                        key={`${entry.environmentId}:${entry.threadId}`}
                        environmentId={entry.environmentId}
                        threadId={entry.threadId}
                        hostLabel={entry.environmentLabel}
                        hasPendingSubagentRequest={entry.hasPendingSubagentRequest}
                        hasPendingUserInput={entry.hasPendingUserInput}
                        onJumpToThread={() => onJumpToThread(entry.environmentId, entry.threadId)}
                      />
                    ))}

                    {/* Manual Needs Review notice */}
                    {task?.manualNeedsYou ? (
                      <div className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5 text-xs">
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="font-medium text-warning">
                            {t("Waiting for your decision")}
                          </span>
                          {task.manualNeedsYouReason ? (
                            <span className="text-muted-foreground">
                              {task.manualNeedsYouReason}
                            </span>
                          ) : null}
                        </div>
                        {canOperate ? (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => void handleToggleManualNeedsYou()}
                            >
                              {t("Back to Doing")}
                            </Button>
                            <Button size="xs" onClick={() => void handleConfirmDone()}>
                              <CheckCheckIcon className="size-3.5" />
                              {t("Confirm done")}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Formal task awaiting human confirmation */}
                    {isFormalAwaitingConfirmation && canOperate ? (
                      <div className="flex items-center justify-between gap-3 rounded-lg border border-success/30 bg-success/5 px-3 py-2.5 text-xs">
                        <span className="font-medium text-foreground">
                          {t("Awaiting confirmation")}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void handleReturnToDoing()}
                          >
                            <RotateCcwIcon className="size-3" />
                            {t("Back to Doing")}
                          </Button>
                          <Button size="xs" onClick={() => void handleConfirmDone()}>
                            <CheckCheckIcon className="size-3.5" />
                            {t("Confirm done")}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {/* Formal task: Read Mode vs Edit Mode */}
                    {task !== null ? (
                      <>
                        {/* Origin source thread link */}
                        {task.sourceEnvironmentId && task.sourceThreadId ? (
                          <div className="flex items-center justify-between rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs">
                            <span className="text-muted-foreground">{t("From source chat")}</span>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                onJumpToThread(task.sourceEnvironmentId!, task.sourceThreadId!)
                              }
                            >
                              {t("Open thread")}
                              <ArrowUpRightIcon className="size-3.5" />
                            </Button>
                          </div>
                        ) : null}

                        {editing ? (
                          <div
                            className="flex flex-col gap-3.5"
                            onPaste={handleEditPaste}
                            onDragOver={(event) => {
                              if (Array.from(event.dataTransfer.types).includes("Files")) {
                                event.preventDefault();
                              }
                            }}
                            onDrop={handleEditDrop}
                          >
                            <ComposerAttachInput
                              ref={editFileInputRef}
                              onPickFiles={(picked) => {
                                if (picked.length > 0) {
                                  setFormDirty(true);
                                  void editUploads.addFiles(picked, savedAttachments.length);
                                }
                              }}
                            />
                            <div className="flex flex-col gap-1">
                              <label className="text-2xs font-medium text-muted-foreground">
                                {t("Title")}
                              </label>
                              <Input
                                value={title}
                                disabled={!canOperate}
                                onChange={(event) => {
                                  setTitle(event.target.value);
                                  setFormDirty(true);
                                }}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                              <div className="flex flex-col gap-1">
                                <span className="text-2xs text-muted-foreground">
                                  {t("Task type")}
                                </span>
                                <Select
                                  value={taskKind}
                                  disabled={!canOperate}
                                  onValueChange={(value) => {
                                    setTaskKind(value ?? NONE_OPTION);
                                    setFormDirty(true);
                                  }}
                                >
                                  <SelectTrigger size="compact">
                                    <SelectValue>{taskKindLabel}</SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup>
                                    <SelectItem value={NONE_OPTION}>{t("No type")}</SelectItem>
                                    {FORK_BOARD_TASK_KINDS.map((kind) => (
                                      <SelectItem key={kind} value={kind}>
                                        {boardTaskKindLabel(kind, t)}
                                      </SelectItem>
                                    ))}
                                  </SelectPopup>
                                </Select>
                              </div>

                              <div className="flex flex-col gap-1">
                                <span className="text-2xs text-muted-foreground">{t("Stage")}</span>
                                <Select
                                  value={stage}
                                  disabled={!canOperate}
                                  onValueChange={(value) => {
                                    if (value === "todo" || value === "doing" || value === "done") {
                                      setStage(value);
                                      setFormDirty(true);
                                    }
                                  }}
                                >
                                  <SelectTrigger size="compact">
                                    <SelectValue>{stageLabel}</SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup>
                                    <SelectItem value="todo">
                                      {t("To do", undefined, "board")}
                                    </SelectItem>
                                    <SelectItem value="doing">
                                      {t("Doing", undefined, "board")}
                                    </SelectItem>
                                    <SelectItem value="done">
                                      {t("Done", undefined, "board")}
                                    </SelectItem>
                                  </SelectPopup>
                                </Select>
                              </div>

                              <div className="flex flex-col gap-1">
                                <span className="text-2xs text-muted-foreground">
                                  {t("Priority")}
                                </span>
                                <Select
                                  value={priority}
                                  disabled={!canOperate}
                                  onValueChange={(value) => {
                                    if (value === "low" || value === "medium" || value === "high") {
                                      setPriority(value);
                                      setFormDirty(true);
                                    }
                                  }}
                                >
                                  <SelectTrigger size="compact">
                                    <SelectValue>{priorityLabel}</SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup>
                                    <SelectItem value="high">{t("High")}</SelectItem>
                                    <SelectItem value="medium">{t("Medium")}</SelectItem>
                                    <SelectItem value="low">{t("Low")}</SelectItem>
                                  </SelectPopup>
                                </Select>
                              </div>

                              <div className="flex flex-col gap-1">
                                <span className="text-2xs text-muted-foreground">
                                  {t("Project")}
                                </span>
                                <Select
                                  value={projectKey}
                                  disabled={!canOperate}
                                  onValueChange={(value) => {
                                    setProjectKey(value ?? NONE_OPTION);
                                    setFormDirty(true);
                                  }}
                                >
                                  <SelectTrigger size="compact">
                                    <SelectValue>{projectLabelText}</SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup>
                                    <SelectItem value={NONE_OPTION}>{t("Unassigned")}</SelectItem>
                                    {preservedProjectOption !== null ? (
                                      <SelectItem value={preservedProjectOption.projectKey}>
                                        {preservedProjectOption.label}
                                      </SelectItem>
                                    ) : null}
                                    {projects.map((project) => (
                                      <SelectItem
                                        key={project.projectKey}
                                        value={project.projectKey}
                                      >
                                        {project.label}
                                      </SelectItem>
                                    ))}
                                  </SelectPopup>
                                </Select>
                              </div>

                              <div className="flex flex-col gap-1">
                                <span className="text-2xs text-muted-foreground">
                                  {t("Preferred host")}
                                </span>
                                <Select
                                  value={preferredEnvId}
                                  disabled={!canOperate}
                                  onValueChange={(value) => {
                                    setPreferredEnvId(value ?? NONE_OPTION);
                                    setFormDirty(true);
                                  }}
                                >
                                  <SelectTrigger size="compact">
                                    <SelectValue>{preferredEnvLabel}</SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup>
                                    <SelectItem value={NONE_OPTION}>{t("All hosts")}</SelectItem>
                                    {environments.map((env) => (
                                      <SelectItem key={env.environmentId} value={env.environmentId}>
                                        {env.label}
                                      </SelectItem>
                                    ))}
                                  </SelectPopup>
                                </Select>
                              </div>
                            </div>

                            <div className="flex flex-col gap-1">
                              <label className="text-2xs font-medium text-muted-foreground">
                                {t("Summary")}
                              </label>
                              <Textarea
                                rows={4}
                                value={description}
                                disabled={!canOperate}
                                onChange={(event) => {
                                  setDescription(event.target.value);
                                  setFormDirty(true);
                                }}
                              />
                            </div>

                            <div className="flex flex-col gap-1">
                              <label className="text-2xs font-medium text-muted-foreground">
                                {t("Confirmed scope")}
                              </label>
                              <Textarea
                                rows={4}
                                value={confirmedScope}
                                disabled={!canOperate}
                                onChange={(event) => {
                                  setConfirmedScope(event.target.value);
                                  setFormDirty(true);
                                }}
                              />
                            </div>

                            <div className="flex flex-col gap-1">
                              <label className="text-2xs font-medium text-muted-foreground">
                                {t("Original words")}
                              </label>
                              <Textarea
                                rows={3}
                                value={rawInput}
                                disabled={!canOperate}
                                onChange={(event) => {
                                  setRawInput(event.target.value);
                                  setFormDirty(true);
                                }}
                              />
                            </div>

                            <div className="flex flex-col gap-1">
                              <label className="text-2xs font-medium text-muted-foreground">
                                {t("Constraints and open questions")}
                              </label>
                              <Textarea
                                rows={3}
                                value={constraints}
                                disabled={!canOperate}
                                onChange={(event) => {
                                  setConstraints(event.target.value);
                                  setFormDirty(true);
                                }}
                              />
                            </div>

                            <div className="flex flex-col gap-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-2xs font-medium text-muted-foreground">
                                  {t("Attachments")}
                                </span>
                                {canOperate ? (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() => editFileInputRef.current?.click()}
                                  >
                                    <PaperclipIcon className="size-3" />
                                    {t("Add attachment")}
                                  </Button>
                                ) : null}
                              </div>
                              <BoardSavedAttachments
                                environmentId={masterEnvironmentId}
                                attachments={savedAttachments}
                                editable={canOperate}
                                onRemove={(attachmentId) => {
                                  setSavedAttachments((prev) =>
                                    prev.filter((item) => item.id !== attachmentId),
                                  );
                                  setFormDirty(true);
                                }}
                              />
                              <BoardDraftAttachments
                                environmentId={masterEnvironmentId}
                                attachments={editUploads.draftAttachments}
                                onRemove={editUploads.removeAttachment}
                                onRetry={editUploads.retryAttachment}
                              />
                              {savedAttachments.length === 0 &&
                              editUploads.draftAttachments.length === 0 ? (
                                <p className="text-2xs text-muted-foreground/75">
                                  {t("Paste or drop images or files here")}
                                </p>
                              ) : null}
                            </div>

                            <div className="flex justify-end gap-2">
                              <Button size="xs" variant="ghost" onClick={handleCancelEdit}>
                                {t("Cancel")}
                              </Button>
                              <Button
                                size="xs"
                                disabled={
                                  saving || title.trim().length === 0 || editUploads.hasUploading
                                }
                                onClick={() => void handleSaveTask()}
                              >
                                {t("Save changes")}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-4">
                            {hasReadableDetails ? (
                              <>
                                {task.description.trim().length > 0 ? (
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-2xs font-medium text-muted-foreground">
                                      {t("Summary")}
                                    </span>
                                    <div className="rounded-lg border border-border/50 bg-card/40 px-3.5 py-2.5 text-sm leading-relaxed">
                                      <ChatMarkdown
                                        text={task.description}
                                        cwd={undefined}
                                        lineBreaks
                                      />
                                    </div>
                                  </div>
                                ) : null}

                                {task.confirmedScope.trim().length > 0 ? (
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-2xs font-medium text-muted-foreground">
                                      {t("Confirmed scope")}
                                    </span>
                                    <div className="rounded-lg border border-border/50 bg-card/40 px-3.5 py-2.5 text-sm leading-relaxed">
                                      <ChatMarkdown
                                        text={task.confirmedScope}
                                        cwd={undefined}
                                        lineBreaks
                                      />
                                    </div>
                                  </div>
                                ) : null}

                                {task.rawInput.trim().length > 0 &&
                                task.rawInput.trim() !== task.title.trim() &&
                                task.rawInput.trim() !== task.description.trim() ? (
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-2xs font-medium text-muted-foreground">
                                      {t("Original words")}
                                    </span>
                                    <div className="rounded-lg border border-border/50 bg-muted/25 px-3.5 py-2.5 text-sm leading-relaxed">
                                      <ChatMarkdown
                                        text={task.rawInput}
                                        cwd={undefined}
                                        lineBreaks
                                      />
                                    </div>
                                  </div>
                                ) : null}

                                {task.constraints.trim().length > 0 ? (
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-2xs font-medium text-muted-foreground">
                                      {t("Constraints and open questions")}
                                    </span>
                                    <div className="rounded-lg border border-border/50 bg-card/40 px-3.5 py-2.5 text-sm leading-relaxed">
                                      <ChatMarkdown
                                        text={task.constraints}
                                        cwd={undefined}
                                        lineBreaks
                                      />
                                    </div>
                                  </div>
                                ) : null}

                                {taskAttachments.length > 0 ? (
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-2xs font-medium text-muted-foreground">
                                      {t("Attachments")} ({taskAttachments.length})
                                    </span>
                                    <BoardSavedAttachments
                                      environmentId={masterEnvironmentId}
                                      attachments={taskAttachments}
                                    />
                                  </div>
                                ) : null}
                              </>
                            ) : (
                              <p className="text-xs text-muted-foreground/75">
                                {t("No details yet")}
                              </p>
                            )}
                          </div>
                        )}

                        {/* Acceptance checklist (always interactive) */}
                        <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
                          <span className="text-2xs font-medium text-muted-foreground">
                            {t("Acceptance criteria")}
                          </span>
                          <div className="flex flex-col gap-1.5">
                            {acceptance.map((item) => (
                              <div
                                key={item.id}
                                className="group/ac flex items-center justify-between gap-2 rounded-md border border-border/50 px-2.5 py-1.5"
                              >
                                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs">
                                  <Checkbox
                                    checked={item.done}
                                    disabled={!canOperate}
                                    onCheckedChange={(checked) =>
                                      handleToggleAcceptance(item.id, checked === true)
                                    }
                                  />
                                  <span
                                    className={
                                      item.done
                                        ? "text-muted-foreground line-through"
                                        : "text-foreground"
                                    }
                                  >
                                    {item.text}
                                  </span>
                                </label>
                                {canOperate ? (
                                  <div className="opacity-0 transition-opacity group-hover/ac:opacity-100 focus-within:opacity-100">
                                    <Button
                                      aria-label={t("Delete")}
                                      size="icon-xs"
                                      variant="ghost"
                                      onClick={() => handleRemoveAcceptance(item.id)}
                                    >
                                      <XIcon className="size-3" />
                                    </Button>
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                          {canOperate ? (
                            <div className="flex items-center gap-1.5">
                              <Input
                                size="sm"
                                value={newAcceptanceText}
                                placeholder={t("Add acceptance item")}
                                onChange={(event) => setNewAcceptanceText(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    handleAddAcceptance();
                                  }
                                }}
                              />
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={newAcceptanceText.trim().length === 0}
                                onClick={handleAddAcceptance}
                              >
                                <PlusIcon className="size-3.5" />
                              </Button>
                            </div>
                          ) : null}
                        </div>

                        {/* Linked cross-environment threads */}
                        <div className="flex flex-col gap-2.5 border-t border-border/60 pt-4">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-2xs font-medium text-muted-foreground">
                              {t("Linked threads")}
                            </span>
                            {canOperate ? (
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => void handleSendToMasterBot()}
                                >
                                  <BotIcon className="size-3.5" />
                                  {t("Send to Bot")}
                                </Button>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => setChatPickerOpen((prev) => !prev)}
                                >
                                  <MessageSquarePlusIcon className="size-3.5" />
                                  {t("Start chat")}
                                </Button>
                              </div>
                            ) : null}
                          </div>

                          {card.linkedThreads.length === 0 ? (
                            <p className="text-xs text-muted-foreground/75">
                              {t("No linked threads yet")}
                            </p>
                          ) : (
                            <div className="flex flex-col gap-1.5">
                              {card.linkedThreads.map((entry) => {
                                const providerRecord =
                                  entry.providerInstanceId !== null
                                    ? (providersByEnv
                                        .get(entry.environmentId)
                                        ?.find(
                                          (provider) =>
                                            provider.instanceId === entry.providerInstanceId,
                                        ) ?? null)
                                    : null;
                                return (
                                  <div
                                    key={`${entry.environmentId}:${entry.threadId}`}
                                    className="flex items-center justify-between gap-2 rounded-md border border-border/65 bg-card/50 px-2.5 py-2 text-xs"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedThreadKey(
                                          linkedThreadKey(entry.environmentId, entry.threadId),
                                        );
                                        setViewMode("chat");
                                      }}
                                      className="flex min-w-0 flex-1 items-center gap-2 text-left transition-opacity hover:opacity-80"
                                    >
                                      {providerRecord ? (
                                        <ProviderInstanceIcon
                                          driverKind={providerRecord.driver}
                                          displayName={
                                            providerRecord.displayName ?? providerRecord.instanceId
                                          }
                                          accentColor={providerRecord.accentColor}
                                          size="compact"
                                          showBadge={false}
                                          className="shrink-0"
                                        />
                                      ) : null}
                                      <div className="flex min-w-0 flex-col">
                                        <span className="truncate font-medium text-foreground">
                                          {entry.title}
                                        </span>
                                        <span className="truncate font-mono text-2xs text-muted-foreground">
                                          {entry.environmentShortLabel}
                                          {entry.model ? ` · ${entry.model}` : ""}
                                        </span>
                                      </div>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-1">
                                      <Button
                                        aria-label={t("Jump to thread")}
                                        size="icon-xs"
                                        variant="ghost"
                                        onClick={() =>
                                          onJumpToThread(entry.environmentId, entry.threadId)
                                        }
                                      >
                                        <ArrowUpRightIcon className="size-3.5" />
                                      </Button>
                                      {canOperate ? (
                                        <Button
                                          aria-label={t("Unlink thread")}
                                          size="icon-xs"
                                          variant="ghost"
                                          onClick={() =>
                                            void handleUnlink(entry.environmentId, entry.threadId)
                                          }
                                        >
                                          <UnlinkIcon className="size-3 text-muted-foreground" />
                                        </Button>
                                      ) : null}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* Optional manual review flag */}
                        {canOperate && !task.manualNeedsYou && task.stage !== "done" ? (
                          <div className="border-t border-border/60 pt-4">
                            {manualFlagOpen ? (
                              <div className="flex items-center gap-1.5">
                                <Input
                                  size="sm"
                                  value={manualReasonDraft}
                                  placeholder={t("Reason (optional)")}
                                  onChange={(event) => setManualReasonDraft(event.target.value)}
                                />
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => void handleToggleManualNeedsYou()}
                                >
                                  <FlagIcon className="size-3" />
                                  {t("Flag for review")}
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label={t("Cancel")}
                                  onClick={() => setManualFlagOpen(false)}
                                >
                                  <XIcon className="size-3.5" />
                                </Button>
                              </div>
                            ) : (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => setManualFlagOpen(true)}
                              >
                                <FlagIcon className="size-3 text-muted-foreground" />
                                {t("Flag for review")}
                              </Button>
                            )}
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </div>

                {task !== null && canOperate ? (
                  <div
                    data-slot="sheet-footer"
                    className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 px-6 py-3"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <Button size="xs" variant="ghost" onClick={() => void handleDelete()}>
                        <Trash2Icon className="size-3.5 text-muted-foreground" />
                        {t("Delete task")}
                      </Button>
                      <div className="flex items-center gap-1.5">
                        {normalizeEditableStage(task.stage) !== "done" ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void handleConfirmDone()}
                          >
                            <CheckCheckIcon className="size-3.5" />
                            {t("Confirm done")}
                          </Button>
                        ) : null}
                        <Button size="xs" variant="outline" onClick={() => void handleArchive()}>
                          <ArchiveIcon className="size-3.5" />
                          {t("Archive")}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
