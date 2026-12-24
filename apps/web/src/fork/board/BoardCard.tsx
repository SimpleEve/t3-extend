// fork: restrained Linear-style board card with hover-only icon actions and zero decorative clutter.
import type { BoardCard as BoardCardModel } from "@t3tools/client-runtime/fork/board/boardProjection";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  CheckCheckIcon,
  CheckIcon,
  EyeIcon,
  MessageSquarePlusIcon,
  PaperclipIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useState, type DragEvent, type MouseEvent } from "react";

import { ThreadGroupIcon } from "../../components/ProjectFavicon";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { BoardProjectBadge, type BoardProjectVisual } from "./BoardProjectBadge";
import { BoardTaskKindBadge } from "./BoardTaskKindBadge";

interface BoardCardProps {
  readonly card: BoardCardModel;
  readonly projectVisual?: BoardProjectVisual | null | undefined;
  readonly selected: boolean;
  readonly canOperate: boolean;
  readonly onSelect: (card: BoardCardModel) => void;
  readonly onJumpToThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onPromoteOrdinary?: (card: BoardCardModel) => void;
  readonly onStartChat?: (card: BoardCardModel) => void;
  readonly onConfirmDone?: (card: BoardCardModel) => void;
  readonly onArchive: (card: BoardCardModel) => Promise<void>;
  readonly onMarkThreadRead?: (card: BoardCardModel) => void;
  readonly onRetryEnrichment?: ((card: BoardCardModel) => void) | undefined;
  readonly onDragStart?: (card: BoardCardModel, event: DragEvent<HTMLDivElement>) => void;
}

function BoardArchiveButton({ card, onArchive }: Pick<BoardCardProps, "card" | "onArchive">) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const thread = card.ordinaryThread;
  const canOperateThread = useEnvironmentScope(
    thread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  if (thread && (!canOperateThread || !threadRuntimeCanArchive(thread.runtime))) return null;

  const label = thread ? t("Archive thread") : t("Archive");
  const handleArchive = async (event: MouseEvent) => {
    event.stopPropagation();
    setPending(true);
    await onArchive(card);
    setPending(false);
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          size="icon-xs"
          variant="ghost"
          disabled={pending}
          onClick={(event) => void handleArchive(event)}
        />
      }
      label={label}
    >
      <ArchiveIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

export function BoardCard({
  card,
  projectVisual,
  selected,
  canOperate,
  onSelect,
  onJumpToThread,
  onPromoteOrdinary,
  onStartChat,
  onConfirmDone,
  onArchive,
  onMarkThreadRead,
  onRetryEnrichment,
  onDragStart,
}: BoardCardProps) {
  const t = useT();
  const providersByEnv = useEnvironmentProviders();

  const primaryThreadEnv = card.primaryThreadRef?.environmentId ?? null;
  const providerRecord =
    primaryThreadEnv !== null && card.providerInstanceId !== null
      ? (providersByEnv
          .get(primaryThreadEnv)
          ?.find((provider) => provider.instanceId === card.providerInstanceId) ?? null)
      : null;

  const hostSummary =
    card.hostShortLabels.length === 0
      ? null
      : card.hostShortLabels.length === 1
        ? card.hostShortLabels[0]
        : t("{count} hosts", { count: card.hostShortLabels.length });

  const statusMeta = resolveStatusMeta(card.runStatus, t);
  const draggable = card.kind === "task" && canOperate;

  const isUnseenOrdinaryReview =
    card.kind === "ordinary" &&
    card.lane === "review" &&
    (card.runStatus === "unseen_done" || card.runStatus === "unseen_failed");
  const isFormalReviewConfirmable = card.kind === "task" && card.lane === "review" && canOperate;
  const primaryThreadGroup = card.threadGroups[0] ?? null;
  const extraThreadGroupCount = card.threadGroups.length > 1 ? card.threadGroups.length - 1 : 0;

  const handleJump = (event: MouseEvent) => {
    event.stopPropagation();
    if (card.primaryThreadRef === null) return;
    onJumpToThread(card.primaryThreadRef.environmentId, card.primaryThreadRef.threadId);
  };

  const handlePromote = (event: MouseEvent) => {
    event.stopPropagation();
    onPromoteOrdinary?.(card);
  };

  const handleStartChat = (event: MouseEvent) => {
    event.stopPropagation();
    onStartChat?.(card);
  };

  const handleConfirmDone = (event: MouseEvent) => {
    event.stopPropagation();
    onConfirmDone?.(card);
  };

  const handleMarkRead = (event: MouseEvent) => {
    event.stopPropagation();
    onMarkThreadRead?.(card);
  };

  const handleApproveShortcut = (event: MouseEvent) => {
    event.stopPropagation();
    onSelect(card);
  };

  const handleRetryEnrichment = (event: MouseEvent) => {
    event.stopPropagation();
    onRetryEnrichment?.(card);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={draggable}
      data-board-card={card.key}
      data-board-card-kind={card.kind}
      data-board-card-groups={
        card.threadGroups.length > 0
          ? card.threadGroups.map((group) => group.id).join(",")
          : undefined
      }
      onDragStart={(event) => {
        if (!draggable) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", card.key);
        onDragStart?.(card, event);
      }}
      onClick={() => onSelect(card)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(card);
        }
      }}
      className={cn(
        "group relative flex cursor-pointer flex-col gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        card.kind === "ordinary"
          ? "border-dashed border-border/75 bg-background/50 hover:border-border hover:bg-card/80"
          : "border-border/65 bg-card/75 hover:border-border hover:bg-card",
        selected && "border-foreground/35 bg-card ring-1 ring-inset ring-foreground/15",
      )}
    >
      {/* Hover-only micro icon actions */}
      <div className="pointer-events-none absolute top-2 right-2 z-10 flex items-center gap-0.5 rounded-md border border-border/70 bg-popover/95 p-0.5 opacity-0 shadow-xs backdrop-blur-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
        {card.kind === "task" &&
        card.enrichmentStatus?.state === "failed" &&
        canOperate &&
        onRetryEnrichment ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Retry organize")}
                size="icon-xs"
                variant="ghost"
                onClick={handleRetryEnrichment}
              />
            }
            label={t("Retry organize")}
          >
            <RotateCcwIcon className="size-3.5 text-destructive" />
          </SharedTooltipTrigger>
        ) : null}
        {card.lane === "review" && card.blockers.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Approve now")}
                size="icon-xs"
                variant="ghost"
                onClick={handleApproveShortcut}
              />
            }
            label={t("Approve now")}
          >
            <CheckIcon className="size-3.5 text-warning" />
          </SharedTooltipTrigger>
        ) : null}
        {isFormalReviewConfirmable && card.blockers.length === 0 ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Confirm done")}
                size="icon-xs"
                variant="ghost"
                onClick={handleConfirmDone}
              />
            }
            label={t("Confirm done")}
          >
            <CheckCheckIcon className="size-3.5 text-success" />
          </SharedTooltipTrigger>
        ) : null}
        {isUnseenOrdinaryReview ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Mark as read")}
                size="icon-xs"
                variant="ghost"
                onClick={handleMarkRead}
              />
            }
            label={t("Mark as read")}
          >
            <EyeIcon className="size-3.5 text-muted-foreground" />
          </SharedTooltipTrigger>
        ) : null}
        {card.kind === "task" && card.lane === "todo" && canOperate ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Start chat")}
                size="icon-xs"
                variant="ghost"
                onClick={handleStartChat}
              />
            }
            label={t("Start chat")}
          >
            <MessageSquarePlusIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {card.kind === "ordinary" && canOperate ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Promote to task")}
                size="icon-xs"
                variant="ghost"
                onClick={handlePromote}
              />
            }
            label={t("Promote to task")}
          >
            <PlusIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {card.primaryThreadRef !== null ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Jump to thread")}
                size="icon-xs"
                variant="ghost"
                onClick={handleJump}
              />
            }
            label={t("Jump to thread")}
          >
            <ArrowUpRightIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {card.lane === "done" && canOperate ? (
          <BoardArchiveButton card={card} onArchive={onArchive} />
        ) : null}
      </div>

      {/* Top metadata line: code + project icon & colored name + host */}
      <div className="flex min-w-0 items-center gap-1.5 pr-6 text-2xs leading-none text-muted-foreground">
        {card.kind === "task" ? (
          <span className="shrink-0 font-mono text-3xs tracking-tight text-muted-foreground/90">
            {card.code}
          </span>
        ) : (
          <span className="shrink-0 text-3xs text-muted-foreground/80">{t("Ordinary thread")}</span>
        )}
        {card.projectLabel ? (
          <>
            <span aria-hidden className="shrink-0 text-border">
              ·
            </span>
            <BoardProjectBadge projectLabel={card.projectLabel} visual={projectVisual} />
          </>
        ) : null}
        {hostSummary ? (
          <>
            <span aria-hidden className="shrink-0 text-border">
              ·
            </span>
            <span className="shrink-0 font-mono text-3xs text-muted-foreground/80">
              {hostSummary}
            </span>
          </>
        ) : null}
      </div>

      {/* Title & quiet 1-2 line description */}
      <div className="flex flex-col gap-1">
        <p className="line-clamp-2 text-xs font-medium leading-snug text-foreground">
          {card.title}
        </p>
        {card.description.trim().length > 0 ? (
          <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground/85">
            {card.description}
          </p>
        ) : null}
      </div>

      {/* Footer: task kind tag, image badge, provider + model on left; status & thread jump chip on right */}
      <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5 text-2xs text-muted-foreground">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {card.taskKind !== null ? <BoardTaskKindBadge kind={card.taskKind} /> : null}
          {card.attachmentCount > 0 ? (
            <span
              data-board-card-attachments={card.attachmentCount}
              aria-label={t("{count} attachments", { count: card.attachmentCount })}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/65 bg-muted/45 px-1.5 py-0.5 font-mono text-3xs leading-none text-muted-foreground"
            >
              <PaperclipIcon className="size-2.5" aria-hidden />
              <span>{card.attachmentCount}</span>
            </span>
          ) : null}
          {primaryThreadGroup !== null ? (
            <SharedTooltipTrigger
              render={
                <span
                  data-board-card-group={primaryThreadGroup.id}
                  className="inline-flex max-w-28 shrink-0 items-center gap-1 rounded-md border border-border/65 bg-muted/45 px-1.5 py-0.5 text-3xs leading-none text-muted-foreground"
                />
              }
              label={card.threadGroups.map((group) => group.name).join(" · ")}
            >
              <ThreadGroupIcon icon={primaryThreadGroup.icon} className="size-2.5 shrink-0" />
              <span className="truncate">{primaryThreadGroup.name}</span>
              {extraThreadGroupCount > 0 ? (
                <span className="shrink-0 font-mono opacity-80">+{extraThreadGroupCount}</span>
              ) : null}
            </SharedTooltipTrigger>
          ) : null}
          {providerRecord !== null || card.modelLabel ? (
            <span className="inline-flex min-w-0 items-center gap-1">
              {providerRecord !== null ? (
                <ProviderInstanceIcon
                  driverKind={providerRecord.driver}
                  displayName={providerRecord.displayName ?? providerRecord.instanceId}
                  accentColor={providerRecord.accentColor}
                  size="compact"
                  showBadge={false}
                  className="shrink-0"
                />
              ) : null}
              {card.modelLabel ? (
                <span className="truncate font-mono text-3xs text-muted-foreground/85">
                  {card.modelLabel}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {card.enrichmentStatus?.state === "pending" ? (
            <span className="inline-flex max-w-32 items-center gap-1 text-2xs text-muted-foreground">
              <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
              <span className="truncate">{t("Organizing…")}</span>
            </span>
          ) : card.enrichmentStatus?.state === "failed" ? (
            <SharedTooltipTrigger
              render={
                <span className="inline-flex max-w-36 items-center gap-1 text-2xs text-destructive" />
              }
              label={card.enrichmentStatus.error?.trim() || t("Auto-organize failed")}
            >
              <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
              <span className="truncate">{t("Auto-organize failed")}</span>
            </SharedTooltipTrigger>
          ) : null}
          {statusMeta !== null ? (
            <span
              className={cn("inline-flex max-w-32 items-center gap-1 text-2xs", statusMeta.tone)}
            >
              <span className={cn("size-1.5 shrink-0 rounded-full", statusMeta.dot)} />
              <span className="truncate">{statusMeta.label}</span>
            </span>
          ) : null}
          {card.linkedThreads.length > 0 && card.primaryThreadRef !== null ? (
            <button
              type="button"
              onClick={handleJump}
              aria-label={t("Jump to thread")}
              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-3xs text-muted-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
            >
              <span>{card.linkedThreads.length}</span>
              <ArrowUpRightIcon className="size-2.5" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function resolveStatusMeta(
  status: BoardCardModel["runStatus"],
  t: ReturnType<typeof useT>,
): { readonly label: string; readonly dot: string; readonly tone: string } | null {
  switch (status) {
    case "needs_approval":
      return {
        label: t("Waiting for approval"),
        dot: "bg-warning",
        tone: "text-warning font-medium",
      };
    case "needs_input":
      return {
        label: t("Waiting for your answer"),
        dot: "bg-warning",
        tone: "text-warning font-medium",
      };
    case "plan_ready":
      return {
        label: t("Plan ready"),
        dot: "bg-violet-500",
        tone: "text-violet-600 dark:text-violet-300 font-medium",
      };
    case "needs_decision":
      return {
        label: t("Waiting for your decision"),
        dot: "bg-warning",
        tone: "text-warning font-medium",
      };
    case "unseen_failed":
      return {
        label: t("Unread failure"),
        dot: "bg-destructive",
        tone: "text-destructive font-medium",
      };
    case "unseen_done":
      return {
        label: t("Unread completion"),
        dot: "bg-success",
        tone: "text-success font-medium",
      };
    case "ready_for_review":
      return {
        label: t("Awaiting confirmation"),
        dot: "bg-success",
        tone: "text-success font-medium",
      };
    case "working":
      return {
        label: t("Working"),
        dot: "bg-success",
        tone: "text-muted-foreground",
      };
    case "waiting_bg":
      return {
        label: t("Waiting in background"),
        dot: "bg-muted-foreground/60",
        tone: "text-muted-foreground/85",
      };
    case "failed":
      return {
        label: t("Failed"),
        dot: "bg-destructive",
        tone: "text-destructive",
      };
    case "done":
      return {
        label: t("Completed"),
        dot: "bg-muted-foreground/45",
        tone: "text-muted-foreground/80",
      };
    case "unstarted":
      return null;
  }
}
