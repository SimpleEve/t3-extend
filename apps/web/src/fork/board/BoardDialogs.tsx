// fork: create-task dialog (Save / Save & start chat) and archived/older-done slide-over sheet.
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
  inferForkBoardTaskKind,
  type EnvironmentId,
  type ForkBoardActiveStage,
  type ForkBoardPriority,
  type ForkBoardTask,
  type ForkBoardTaskKind,
} from "@t3tools/contracts";
import { MessageSquarePlusIcon, PaperclipIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";

import { ComposerAttachInput } from "../../components/chat/ComposerAttachmentStrip";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "../../components/ui/sheet";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { useT } from "../../hooks/useT";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  BoardDraftAttachments,
  extractClipboardAttachmentFiles,
  useBoardAttachmentUploads,
} from "./BoardAttachments";
import { BoardProjectBadge, type BoardProjectVisual } from "./BoardProjectBadge";
import { BoardTaskKindBadge, boardTaskKindLabel } from "./BoardTaskKindBadge";
import { forkBoardCommands } from "./boardStore";

const NONE_OPTION = "__none__";
const AUTO_OPTION = "__auto__";

export function BoardCreateTaskDialog({
  open,
  defaultStage,
  masterEnvironmentId,
  projects,
  environments,
  onOpenChange,
  onCreated,
  onCreatedAndStartChat,
}: {
  readonly open: boolean;
  readonly defaultStage: ForkBoardActiveStage;
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly projects: ReadonlyArray<BoardProjectInfo>;
  readonly environments: ReadonlyArray<BoardEnvironmentInfo>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (task: ForkBoardTask) => void;
  readonly onCreatedAndStartChat?: (task: ForkBoardTask) => void;
}) {
  const t = useT();
  const createTask = useAtomCommand(forkBoardCommands.createTask, { reportFailure: false });
  const uploads = useBoardAttachmentUploads(masterEnvironmentId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [stage, setStage] = useState<ForkBoardActiveStage>(defaultStage);
  const [priority, setPriority] = useState<ForkBoardPriority>("medium");
  const [taskKind, setTaskKind] = useState<string>(AUTO_OPTION);
  const [projectKey, setProjectKey] = useState<string>(NONE_OPTION);
  const [preferredEnvId, setPreferredEnvId] = useState<string>(NONE_OPTION);
  const [submitting, setSubmitting] = useState(false);

  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setStage(defaultStage);
      setTitle("");
      setDescription("");
      setPriority("medium");
      setTaskKind(AUTO_OPTION);
      setProjectKey(NONE_OPTION);
      setPreferredEnvId(NONE_OPTION);
    }
  }

  const clearUploadsRef = useRef(uploads.clearAttachments);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest cleanup handle for dialog close reset
  useEffect(() => {
    clearUploadsRef.current = uploads.clearAttachments;
  }, [uploads.clearAttachments]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases unsaved uploaded attachments when dialog closes
  useEffect(() => {
    if (!open) {
      clearUploadsRef.current();
    }
  }, [open]);

  const handlePaste = (event: ClipboardEvent<HTMLElement>) => {
    const extracted = extractClipboardAttachmentFiles(event.clipboardData);
    if (extracted.files.length === 0) return;
    if (extracted.preventDefault) {
      event.preventDefault();
    }
    void uploads.addFiles(extracted.files);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    void uploads.addFiles(files);
  };

  const handleSubmit = async (startChatAfter: boolean) => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || masterEnvironmentId === null || submitting) return;
    if (uploads.hasUploading) {
      toastManager.add({ type: "info", title: t("Wait for attachments to finish uploading") });
      return;
    }
    if (uploads.hasFailed) {
      toastManager.add({
        type: "warning",
        title: t("Some attachments failed to upload. Retry or remove them before saving."),
      });
      return;
    }
    if (startChatAfter && projectKey === NONE_OPTION) {
      toastManager.add({
        type: "warning",
        title: t("Select a project first to start a chat"),
      });
      return;
    }
    setSubmitting(true);
    const chosenProject =
      projectKey === NONE_OPTION
        ? null
        : (projects.find((entry) => entry.projectKey === projectKey) ?? null);
    const chosenEnv = preferredEnvId === NONE_OPTION ? null : (preferredEnvId as EnvironmentId);
    const explicitTaskKind: ForkBoardTaskKind | undefined =
      taskKind !== AUTO_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
        ? (taskKind as ForkBoardTaskKind)
        : undefined;
    const readyAttachments = uploads.toReadyAttachments();

    const result = await createTask({
      environmentId: masterEnvironmentId,
      input: {
        title: trimmedTitle,
        description: description.trim(),
        stage,
        priority,
        ...(explicitTaskKind !== undefined ? { taskKind: explicitTaskKind } : {}),
        ...(readyAttachments.length > 0 ? { attachments: [...readyAttachments] } : {}),
        projectKey: chosenProject?.projectKey ?? null,
        projectLabel: chosenProject?.label ?? null,
        preferredEnvironmentId: chosenEnv,
        rawInput: description.trim() || trimmedTitle,
      },
    });
    setSubmitting(false);

    if (result._tag === "Success") {
      uploads.clearAttachments({ keepUploadedOnServer: true });
      toastManager.add({ type: "success", title: t("Task created") });
      onOpenChange(false);
      if (startChatAfter && onCreatedAndStartChat) {
        onCreatedAndStartChat(result.value);
      } else {
        onCreated?.(result.value);
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failure instanceof Error ? failure.message : String(failure),
      });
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
  const combinedText = `${title}\n${description}`.trim();
  const previewInferredKind = combinedText.length > 0 ? inferForkBoardTaskKind(combinedText) : null;
  const taskKindLabel =
    taskKind !== AUTO_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
      ? boardTaskKindLabel(taskKind as ForkBoardTaskKind, t)
      : previewInferredKind !== null
        ? t("Auto · {type}", { type: boardTaskKindLabel(previewInferredKind, t) })
        : t("Auto type");
  const projectLabelText =
    projectKey === NONE_OPTION
      ? t("Unassigned")
      : (projects.find((project) => project.projectKey === projectKey)?.label ?? t("Unassigned"));
  const preferredEnvLabel =
    preferredEnvId === NONE_OPTION
      ? t("All hosts")
      : (environments.find((env) => env.environmentId === preferredEnvId)?.label ?? t("All hosts"));

  const canSave =
    title.trim().length > 0 && masterEnvironmentId !== null && !submitting && !uploads.hasUploading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("New task")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div
            className="flex flex-col gap-3.5"
            onPaste={handlePaste}
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.types).includes("Files")) {
                event.preventDefault();
              }
            }}
            onDrop={handleDrop}
          >
            <ComposerAttachInput
              ref={fileInputRef}
              onPickFiles={(picked) => {
                if (picked.length > 0) {
                  void uploads.addFiles(picked);
                }
              }}
            />
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t("Title")}</label>
              <Input
                autoFocus
                value={title}
                placeholder={t("Describe what you want to do…")}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void handleSubmit(false);
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t("Summary")}</label>
              <Textarea
                rows={4}
                value={description}
                placeholder={t(
                  "Write your task in detail… Supports multiple lines, images, and files (⌘/Ctrl + Enter to save)",
                )}
                onChange={(event) => setDescription(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void handleSubmit(false);
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("Attachments")}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <PaperclipIcon className="size-3" />
                  {t("Add attachment")}
                </Button>
              </div>
              {uploads.draftAttachments.length > 0 ? (
                <BoardDraftAttachments
                  environmentId={masterEnvironmentId}
                  attachments={uploads.draftAttachments}
                  onRemove={uploads.removeAttachment}
                  onRetry={uploads.retryAttachment}
                />
              ) : (
                <p className="text-2xs text-muted-foreground/75">
                  {t("Paste or drop images or files here")}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  {t("Task type")}
                </label>
                <Select
                  value={taskKind}
                  onValueChange={(value) => setTaskKind(value ?? AUTO_OPTION)}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{taskKindLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={AUTO_OPTION}>{t("Auto type")}</SelectItem>
                    {FORK_BOARD_TASK_KINDS.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        {boardTaskKindLabel(kind, t)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">{t("Project")}</label>
                <Select
                  value={projectKey}
                  onValueChange={(value) => setProjectKey(value ?? NONE_OPTION)}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{projectLabelText}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={NONE_OPTION}>{t("Unassigned")}</SelectItem>
                    {projects.map((project) => (
                      <SelectItem key={project.projectKey} value={project.projectKey}>
                        {project.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  {t("Preferred host")}
                </label>
                <Select
                  value={preferredEnvId}
                  onValueChange={(value) => setPreferredEnvId(value ?? NONE_OPTION)}
                >
                  <SelectTrigger size="sm">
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

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">{t("Stage")}</label>
                <Select
                  value={stage}
                  onValueChange={(value) => {
                    if (value === "todo" || value === "doing" || value === "done") setStage(value);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{stageLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="todo">{t("To do", undefined, "board")}</SelectItem>
                    <SelectItem value="doing">{t("Doing", undefined, "board")}</SelectItem>
                    <SelectItem value="done">{t("Done", undefined, "board")}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">{t("Priority")}</label>
                <Select
                  value={priority}
                  onValueChange={(value) => {
                    if (value === "low" || value === "medium" || value === "high") {
                      setPriority(value);
                    }
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{priorityLabel}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="high">{t("High")}</SelectItem>
                    <SelectItem value="medium">{t("Medium")}</SelectItem>
                    <SelectItem value="low">{t("Low")}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!canSave}
            onClick={() => void handleSubmit(false)}
          >
            {t("Save")}
          </Button>
          {onCreatedAndStartChat ? (
            <Button
              size="sm"
              disabled={!canSave || projectKey === NONE_OPTION}
              onClick={() => void handleSubmit(true)}
            >
              <MessageSquarePlusIcon className="size-3.5" />
              {t("Save & start chat")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BoardArchiveSheet({
  open,
  archivedCards,
  olderDoneCards,
  onArchiveTask,
  projectVisualsByKey,
  masterEnvironmentId,
  canOperate,
  onOpenChange,
  onSelectCard,
}: {
  readonly open: boolean;
  readonly archivedCards: ReadonlyArray<BoardCard>;
  readonly olderDoneCards: ReadonlyArray<BoardCard>;
  readonly onArchiveTask: (taskId: string) => Promise<boolean>;
  readonly projectVisualsByKey: ReadonlyMap<string, BoardProjectVisual>;
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly canOperate: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectCard?: (card: BoardCard) => void;
}) {
  const t = useT();
  const restoreTask = useAtomCommand(forkBoardCommands.restoreTask, { reportFailure: false });
  const deleteTask = useAtomCommand(forkBoardCommands.deleteTask, { reportFailure: false });
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const handleRestore = async (taskId: string) => {
    if (masterEnvironmentId === null || !canOperate) return;
    setBusyTaskId(taskId);
    const result = await restoreTask({
      environmentId: masterEnvironmentId,
      input: { taskId, stage: "todo" },
    });
    setBusyTaskId(null);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Task restored") });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failure instanceof Error ? failure.message : String(failure),
      });
    }
  };

  const handleArchiveOlderDone = async (taskId: string) => {
    setBusyTaskId(taskId);
    await onArchiveTask(taskId);
    setBusyTaskId(null);
  };

  const handleDelete = async (taskId: string) => {
    if (masterEnvironmentId === null || !canOperate) return;
    setBusyTaskId(taskId);
    const result = await deleteTask({
      environmentId: masterEnvironmentId,
      input: { taskId },
    });
    setBusyTaskId(null);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Task deleted") });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failure instanceof Error ? failure.message : String(failure),
      });
    }
  };

  const totalCount = archivedCards.length + olderDoneCards.length;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>{t("Archived tasks")}</SheetTitle>
          <SheetDescription>{totalCount}</SheetDescription>
        </SheetHeader>
        <div data-slot="sheet-panel" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {totalCount === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              {t("No archived tasks yet.")}
            </p>
          ) : (
            <div className="flex flex-col gap-5">
              {olderDoneCards.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <span className="text-2xs font-medium text-muted-foreground">
                    {t("Earlier completed")} ({olderDoneCards.length})
                  </span>
                  {olderDoneCards.map((card) => {
                    const taskId = card.task?.id ?? card.key;
                    const busy = busyTaskId === taskId;
                    return (
                      <div
                        key={card.key}
                        className="flex items-start justify-between gap-3 rounded-lg border border-border/65 bg-card/60 px-3 py-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            onSelectCard?.(card);
                          }}
                          className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                        >
                          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                            <span className="font-mono">{card.code}</span>
                            {card.projectLabel ? (
                              <BoardProjectBadge
                                projectLabel={card.projectLabel}
                                visual={
                                  card.projectKey !== null
                                    ? projectVisualsByKey.get(card.projectKey)
                                    : null
                                }
                              />
                            ) : null}
                            {card.taskKind !== null ? (
                              <BoardTaskKindBadge kind={card.taskKind} />
                            ) : null}
                          </div>
                          <p className="text-xs font-medium text-foreground">{card.title}</p>
                        </button>
                        {canOperate ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleArchiveOlderDone(taskId)}
                            >
                              {t("Archive")}
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void handleRestore(taskId)}
                            >
                              <RotateCcwIcon className="size-3" />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {archivedCards.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {olderDoneCards.length > 0 ? (
                    <span className="text-2xs font-medium text-muted-foreground">
                      {t("Archived tasks")} ({archivedCards.length})
                    </span>
                  ) : null}
                  {archivedCards.map((card) => {
                    const taskId = card.task?.id ?? card.key;
                    const busy = busyTaskId === taskId;
                    return (
                      <div
                        key={card.key}
                        className="flex items-start justify-between gap-3 rounded-lg border border-border/65 bg-card/60 px-3 py-2.5"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                            <span className="font-mono">{card.code}</span>
                            {card.projectLabel ? (
                              <BoardProjectBadge
                                projectLabel={card.projectLabel}
                                visual={
                                  card.projectKey !== null
                                    ? projectVisualsByKey.get(card.projectKey)
                                    : null
                                }
                              />
                            ) : null}
                            {card.taskKind !== null ? (
                              <BoardTaskKindBadge kind={card.taskKind} />
                            ) : null}
                          </div>
                          <p className="text-xs font-medium text-foreground">{card.title}</p>
                        </div>
                        {canOperate ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleRestore(taskId)}
                            >
                              <RotateCcwIcon className="size-3" />
                              {t("Restore to To do")}
                            </Button>
                            <Button
                              aria-label={t("Delete task")}
                              size="icon-xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void handleDelete(taskId)}
                            >
                              <Trash2Icon className="size-3.5 text-muted-foreground" />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
