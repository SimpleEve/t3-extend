// fork: borderless Linear-style swimlane column with subtle hairline header and drag-drop support.
import type {
  BoardCard as BoardCardModel,
  BoardLaneId,
} from "@t3tools/client-runtime/fork/board/boardProjection";
import type { EnvironmentId, ForkBoardActiveStage, ThreadId } from "@t3tools/contracts";
import { PlusIcon } from "lucide-react";
import { useState, type DragEvent } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { BoardCard } from "./BoardCard";
import type { BoardProjectVisual } from "./BoardProjectBadge";

interface BoardLaneProps {
  readonly laneId: BoardLaneId;
  readonly cards: ReadonlyArray<BoardCardModel>;
  readonly projectVisualsByKey: ReadonlyMap<string, BoardProjectVisual>;
  readonly selectedCardKey: string | null;
  readonly canOperate: boolean;
  readonly compactHeader?: boolean;
  readonly onSelectCard: (card: BoardCardModel) => void;
  readonly onJumpToThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onPromoteOrdinary: (card: BoardCardModel) => void;
  readonly onStartChat: (card: BoardCardModel) => void;
  readonly onConfirmDone: (card: BoardCardModel) => void;
  readonly onArchive: (card: BoardCardModel) => Promise<void>;
  readonly onMarkThreadRead: (card: BoardCardModel) => void;
  readonly onRetryEnrichment?: ((card: BoardCardModel) => void) | undefined;
  readonly onQuickCreate?: (stage: ForkBoardActiveStage) => void;
  readonly onDropCard: (cardKey: string, targetLane: BoardLaneId) => void;
}

export function BoardLane({
  laneId,
  cards,
  projectVisualsByKey,
  selectedCardKey,
  canOperate,
  compactHeader = false,
  onSelectCard,
  onJumpToThread,
  onPromoteOrdinary,
  onStartChat,
  onConfirmDone,
  onArchive,
  onMarkThreadRead,
  onRetryEnrichment,
  onQuickCreate,
  onDropCard,
}: BoardLaneProps) {
  const t = useT();
  const [dragOver, setDragOver] = useState(false);

  const laneLabel =
    laneId === "todo"
      ? t("To do", undefined, "board")
      : laneId === "doing"
        ? t("Doing", undefined, "board")
        : laneId === "review"
          ? t("Needs review", undefined, "board")
          : t("Done", undefined, "board");

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!canOperate) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (!canOperate) return;
    const cardKey = event.dataTransfer.getData("text/plain");
    if (cardKey) onDropCard(cardKey, laneId);
  };

  return (
    <section
      aria-label={laneLabel}
      data-board-lane={laneId}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "flex min-h-0 min-w-52 flex-1 flex-col rounded-lg transition-colors",
        dragOver && "bg-accent/35 ring-1 ring-inset ring-border",
      )}
    >
      {!compactHeader ? (
        <header className="group/lane flex h-9 shrink-0 items-center justify-between border-b border-border/60 px-1">
          <div className="flex items-center gap-2">
            {laneId === "review" ? (
              <span className="size-1.5 rounded-full bg-warning" aria-hidden />
            ) : null}
            {laneId === "done" ? (
              <span className="size-1.5 rounded-full bg-success/70" aria-hidden />
            ) : null}
            <h2
              className={cn(
                "text-xs font-medium tracking-wide",
                laneId === "review" && cards.length > 0
                  ? "text-foreground"
                  : "text-muted-foreground",
              )}
            >
              {laneLabel}
            </h2>
            <span className="font-mono text-2xs text-muted-foreground/75">{cards.length}</span>
          </div>

          {laneId !== "review" && canOperate && onQuickCreate ? (
            <div className="opacity-0 transition-opacity group-hover/lane:opacity-100 focus-within:opacity-100">
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={t("New task")}
                    size="icon-xs"
                    variant="ghost"
                    onClick={() => onQuickCreate(laneId)}
                  />
                }
                label={t("New task")}
              >
                <PlusIcon className="size-3.5" />
              </SharedTooltipTrigger>
            </div>
          ) : null}
        </header>
      ) : null}

      <div className="flex min-h-20 flex-1 flex-col gap-2 overflow-y-auto px-0.5 py-2.5">
        {cards.length === 0 ? (
          <p className="px-1 py-4 text-xs text-muted-foreground/55">{t("No tasks in this lane")}</p>
        ) : (
          cards.map((card) => (
            <BoardCard
              key={card.key}
              card={card}
              projectVisual={
                card.projectKey !== null ? projectVisualsByKey.get(card.projectKey) : null
              }
              selected={selectedCardKey === card.key}
              canOperate={canOperate}
              onSelect={onSelectCard}
              onJumpToThread={onJumpToThread}
              onPromoteOrdinary={onPromoteOrdinary}
              onStartChat={onStartChat}
              onConfirmDone={onConfirmDone}
              onArchive={onArchive}
              onMarkThreadRead={onMarkThreadRead}
              onRetryEnrichment={onRetryEnrichment}
            />
          ))
        )}
      </div>
    </section>
  );
}
