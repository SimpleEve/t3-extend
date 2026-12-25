// fork: mobile presentation metadata for board lanes, task kinds, priorities, and card run statuses.
import type { BoardCard, BoardLaneId } from "@t3tools/client-runtime/fork/board/boardProjection";
import type { ForkBoardPriority, ForkBoardTaskKind } from "@t3tools/contracts";

import type { useT } from "../../hooks/useT";

type Translate = ReturnType<typeof useT>;

export const BOARD_LANES: ReadonlyArray<BoardLaneId> = ["todo", "doing", "review", "done"];

export function boardLaneLabel(lane: BoardLaneId, t: Translate): string {
  switch (lane) {
    case "todo":
      return t("To do", undefined, "board");
    case "doing":
      return t("Doing", undefined, "board");
    case "review":
      return t("Needs review", undefined, "board");
    case "done":
      return t("Done", undefined, "board");
  }
}

export function boardTaskKindLabel(kind: ForkBoardTaskKind, t: Translate): string {
  switch (kind) {
    case "feature":
      return t("Feature", undefined, "board kind");
    case "bug":
      return t("Bug", undefined, "board kind");
    case "improvement":
      return t("Improvement", undefined, "board kind");
    case "chore":
      return t("Chore", undefined, "board kind");
    case "research":
      return t("Research", undefined, "board kind");
  }
}

export function boardTaskKindBadgeClasses(kind: ForkBoardTaskKind): {
  readonly container: string;
  readonly text: string;
} {
  switch (kind) {
    case "bug":
      return { container: "bg-danger/15", text: "text-danger-foreground" };
    case "feature":
      return { container: "bg-primary/15", text: "text-primary" };
    case "improvement":
      return { container: "bg-success/15", text: "text-success-foreground" };
    case "research":
      return { container: "bg-warning/15", text: "text-warning-foreground" };
    case "chore":
      return { container: "bg-subtle-strong", text: "text-foreground-muted" };
  }
}

export function boardPriorityLabel(priority: ForkBoardPriority, t: Translate): string {
  switch (priority) {
    case "high":
      return t("High");
    case "low":
      return t("Low");
    case "medium":
      return t("Medium");
  }
}

export function boardCardStatusMeta(
  status: BoardCard["runStatus"],
  t: Translate,
): { readonly label: string; readonly dotClass: string; readonly textClass: string } | null {
  switch (status) {
    case "needs_approval":
      return {
        label: t("Waiting for approval"),
        dotClass: "bg-warning",
        textClass: "text-warning-foreground font-t3-medium",
      };
    case "needs_input":
      return {
        label: t("Waiting for your answer"),
        dotClass: "bg-warning",
        textClass: "text-warning-foreground font-t3-medium",
      };
    case "plan_ready":
      return {
        label: t("Plan ready"),
        dotClass: "bg-primary",
        textClass: "text-primary font-t3-medium",
      };
    case "needs_decision":
      return {
        label: t("Waiting for your decision"),
        dotClass: "bg-warning",
        textClass: "text-warning-foreground font-t3-medium",
      };
    case "unseen_failed":
      return {
        label: t("Unread failure"),
        dotClass: "bg-danger",
        textClass: "text-danger-foreground font-t3-medium",
      };
    case "unseen_done":
      return {
        label: t("Unread completion"),
        dotClass: "bg-success",
        textClass: "text-success-foreground font-t3-medium",
      };
    case "ready_for_review":
      return {
        label: t("Awaiting confirmation"),
        dotClass: "bg-success",
        textClass: "text-success-foreground font-t3-medium",
      };
    case "working":
      return {
        label: t("Working"),
        dotClass: "bg-success",
        textClass: "text-foreground-muted",
      };
    case "waiting_bg":
      return {
        label: t("Waiting in background"),
        dotClass: "bg-foreground-muted",
        textClass: "text-foreground-muted",
      };
    case "failed":
      return {
        label: t("Failed"),
        dotClass: "bg-danger",
        textClass: "text-danger-foreground",
      };
    case "done":
      return {
        label: t("Completed"),
        dotClass: "bg-foreground-muted/50",
        textClass: "text-foreground-muted",
      };
    case "unstarted":
      return null;
  }
}
