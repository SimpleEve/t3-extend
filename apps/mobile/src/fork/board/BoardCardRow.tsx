// fork: mobile touch-friendly project board card with contextual primary action and stage menu.
import type { BoardCard, BoardLaneId } from "@t3tools/client-runtime/fork/board/boardProjection";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import {
  boardCardStatusMeta,
  boardTaskKindBadgeClasses,
  boardTaskKindLabel,
} from "./boardTaskMeta";

export interface BoardCardRowProps {
  readonly card: BoardCard;
  readonly canOperate: boolean;
  readonly onPress: (card: BoardCard) => void;
  readonly onJumpToThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onMoveLane: (card: BoardCard, targetLane: BoardLaneId) => void;
  readonly onStartChat: (card: BoardCard) => void;
  readonly onConfirmDone: (card: BoardCard) => void;
  readonly onPromoteOrdinary: (card: BoardCard) => void;
  readonly onMarkRead: (card: BoardCard) => void;
  readonly onRetryEnrichment: (card: BoardCard) => void;
  readonly onArchive: (card: BoardCard) => void;
}

export function BoardCardRow(props: BoardCardRowProps) {
  const t = useT();
  const { card, canOperate } = props;
  const statusMeta = boardCardStatusMeta(card.runStatus, t);
  const hostSummary =
    card.hostShortLabels.length === 0
      ? null
      : card.hostShortLabels.length === 1
        ? card.hostShortLabels[0]
        : t("{count} hosts", { count: card.hostShortLabels.length });

  const primaryThreadGroup = card.threadGroups[0] ?? null;
  const isUnseenOrdinaryReview =
    card.kind === "ordinary" &&
    card.lane === "review" &&
    (card.runStatus === "unseen_done" || card.runStatus === "unseen_failed");
  const isFormalReviewConfirmable =
    card.kind === "task" && card.lane === "review" && card.blockers.length === 0 && canOperate;

  const menuActions = (() => {
    const actions: Array<{ id: string; title: string; attributes?: { destructive?: boolean } }> =
      [];
    if (card.primaryThreadRef !== null) {
      actions.push({ id: "jump", title: t("Jump to thread") });
    }
    if (card.kind === "task" && canOperate) {
      actions.push({ id: "start-chat", title: t("Start chat") });
      if (card.lane !== "todo")
        actions.push({ id: "lane:todo", title: t("To do", undefined, "board") });
      if (card.lane !== "doing")
        actions.push({ id: "lane:doing", title: t("Doing", undefined, "board") });
      if (card.lane !== "review") actions.push({ id: "lane:review", title: t("Flag for review") });
      if (card.lane !== "done") actions.push({ id: "lane:done", title: t("Confirm done") });
      actions.push({ id: "archive", title: t("Archive"), attributes: { destructive: true } });
    } else if (card.kind === "ordinary" && canOperate) {
      actions.push({ id: "promote", title: t("Promote to task") });
    }
    return actions;
  })();

  const handleMenuAction = (actionId: string) => {
    if (actionId === "jump" && card.primaryThreadRef) {
      props.onJumpToThread(card.primaryThreadRef.environmentId, card.primaryThreadRef.threadId);
    } else if (actionId === "start-chat") {
      props.onStartChat(card);
    } else if (actionId === "lane:todo") {
      props.onMoveLane(card, "todo");
    } else if (actionId === "lane:doing") {
      props.onMoveLane(card, "doing");
    } else if (actionId === "lane:review") {
      props.onMoveLane(card, "review");
    } else if (actionId === "lane:done") {
      props.onMoveLane(card, "done");
    } else if (actionId === "archive") {
      props.onArchive(card);
    } else if (actionId === "promote") {
      props.onPromoteOrdinary(card);
    }
  };

  const quickAction = (() => {
    if (card.kind === "task" && card.enrichmentStatus?.state === "failed" && canOperate) {
      return {
        label: t("Retry organize"),
        tone: "danger" as const,
        onPress: () => props.onRetryEnrichment(card),
      };
    }
    if (card.lane === "review" && card.blockers.length > 0) {
      return {
        label: t("Approve now"),
        tone: "warning" as const,
        onPress: () => props.onPress(card),
      };
    }
    if (isFormalReviewConfirmable) {
      return {
        label: t("Confirm done"),
        tone: "success" as const,
        onPress: () => props.onConfirmDone(card),
      };
    }
    if (isUnseenOrdinaryReview) {
      return {
        label: t("Mark as read"),
        tone: "neutral" as const,
        onPress: () => props.onMarkRead(card),
      };
    }
    if (card.kind === "task" && card.lane === "todo" && canOperate) {
      return {
        label: t("Start chat"),
        tone: "primary" as const,
        onPress: () => props.onStartChat(card),
      };
    }
    if (card.kind === "ordinary" && canOperate) {
      return {
        label: t("Promote to task"),
        tone: "neutral" as const,
        onPress: () => props.onPromoteOrdinary(card),
      };
    }
    return null;
  })();

  const kindStyle = card.taskKind !== null ? boardTaskKindBadgeClasses(card.taskKind) : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={card.title}
      onPress={() => props.onPress(card)}
      className={cn(
        "gap-2 rounded-2xl border px-3.5 py-3 active:opacity-80",
        card.kind === "ordinary"
          ? "border-dashed border-border bg-screen"
          : "border-border-subtle bg-grouped-card",
      )}
    >
      {/* Top metadata row */}
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
          <Text className="shrink-0 font-mono text-xs text-foreground-muted" numberOfLines={1}>
            {card.kind === "task" ? card.code : t("Ordinary thread")}
          </Text>
          {card.projectLabel ? (
            <>
              <Text className="text-xs text-foreground-muted">·</Text>
              <Text className="min-w-0 shrink text-xs text-foreground-secondary" numberOfLines={1}>
                {card.projectLabel}
              </Text>
            </>
          ) : null}
          {hostSummary ? (
            <>
              <Text className="text-xs text-foreground-muted">·</Text>
              <Text className="shrink-0 font-mono text-xs text-foreground-muted" numberOfLines={1}>
                {hostSummary}
              </Text>
            </>
          ) : null}
        </View>

        {menuActions.length > 0 ? (
          <Menu
            actions={menuActions}
            onPressAction={({ nativeEvent }) => handleMenuAction(nativeEvent.event)}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Board actions")}
              hitSlop={10}
              className="size-7 items-center justify-center rounded-full active:bg-subtle"
            >
              <SymbolView name="ellipsis" size={16} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </Menu>
        ) : null}
      </View>

      {/* Title and description */}
      <View className="gap-1">
        <Text className="font-t3-medium text-base leading-snug text-foreground" numberOfLines={2}>
          {card.title}
        </Text>
        {card.description.trim().length > 0 ? (
          <Text className="text-sm leading-snug text-foreground-muted" numberOfLines={2}>
            {card.description}
          </Text>
        ) : null}
      </View>

      {/* Badges & status footer */}
      <View className="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
          {card.taskKind !== null && kindStyle !== null ? (
            <View className={cn("rounded-md px-2 py-0.5", kindStyle.container)}>
              <Text className={cn("font-t3-medium text-xs", kindStyle.text)}>
                {boardTaskKindLabel(card.taskKind, t)}
              </Text>
            </View>
          ) : null}
          {card.attachmentCount > 0 ? (
            <View className="flex-row items-center gap-1 rounded-md bg-subtle px-1.5 py-0.5">
              <SymbolView name="paperclip" size={11} tintColorClassName="accent-icon-muted" />
              <Text className="font-mono text-xs text-foreground-muted">
                {card.attachmentCount}
              </Text>
            </View>
          ) : null}
          {primaryThreadGroup !== null ? (
            <View className="max-w-[120px] rounded-md bg-subtle px-1.5 py-0.5">
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {primaryThreadGroup.name}
              </Text>
            </View>
          ) : null}
          {card.modelLabel ? (
            <Text
              className="max-w-[130px] font-mono text-xs text-foreground-muted"
              numberOfLines={1}
            >
              {card.modelLabel}
            </Text>
          ) : null}
        </View>

        <View className="shrink-0 flex-row items-center gap-2">
          {card.enrichmentStatus?.state === "pending" ? (
            <View className="flex-row items-center gap-1">
              <View className="size-1.5 rounded-full bg-foreground-muted" />
              <Text className="text-xs text-foreground-muted">{t("Organizing…")}</Text>
            </View>
          ) : card.enrichmentStatus?.state === "failed" ? (
            <View className="flex-row items-center gap-1">
              <View className="size-1.5 rounded-full bg-danger" />
              <Text className="text-xs text-danger-foreground">{t("Auto-organize failed")}</Text>
            </View>
          ) : null}
          {statusMeta !== null ? (
            <View className="flex-row items-center gap-1">
              <View className={cn("size-1.5 rounded-full", statusMeta.dotClass)} />
              <Text className={cn("text-xs", statusMeta.textClass)} numberOfLines={1}>
                {statusMeta.label}
              </Text>
            </View>
          ) : null}
          {card.linkedThreads.length > 0 && card.primaryThreadRef !== null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Jump to thread")}
              hitSlop={6}
              onPress={() =>
                props.onJumpToThread(
                  card.primaryThreadRef!.environmentId,
                  card.primaryThreadRef!.threadId,
                )
              }
              className="flex-row items-center gap-0.5 rounded-md bg-subtle px-1.5 py-0.5 active:opacity-70"
            >
              <Text className="font-mono text-xs text-foreground-muted">
                {card.linkedThreads.length}
              </Text>
              <SymbolView name="arrow.up.right" size={11} tintColorClassName="accent-icon-muted" />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Primary contextual quick action for touch ergonomics */}
      {quickAction !== null ? (
        <View className="flex-row justify-end border-t border-border-subtle pt-2">
          <Pressable
            accessibilityRole="button"
            onPress={quickAction.onPress}
            className={cn(
              "rounded-full px-3 py-1.5 active:opacity-75",
              quickAction.tone === "primary"
                ? "bg-primary/15"
                : quickAction.tone === "success"
                  ? "bg-success/15"
                  : quickAction.tone === "warning"
                    ? "bg-warning/20"
                    : quickAction.tone === "danger"
                      ? "bg-danger/15"
                      : "bg-subtle",
            )}
          >
            <Text
              className={cn(
                "font-t3-medium text-xs",
                quickAction.tone === "primary"
                  ? "text-primary"
                  : quickAction.tone === "success"
                    ? "text-success-foreground"
                    : quickAction.tone === "warning"
                      ? "text-warning-foreground"
                      : quickAction.tone === "danger"
                        ? "text-danger-foreground"
                        : "text-foreground-secondary",
              )}
            >
              {quickAction.label}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </Pressable>
  );
}
