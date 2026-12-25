// fork: mobile draft-chat banner displaying the attached board task card with expandable brief and detach button.
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import {
  buildBoardTaskBriefMarkdown,
  detachBoardTaskFromDraft,
  useAttachedBoardTask,
} from "./boardDraftLinkStore";
import { boardTaskKindBadgeClasses, boardTaskKindLabel } from "./boardTaskMeta";

export function ForkBoardDraftCardBanner(props: { readonly requestId: string | null | undefined }) {
  const t = useT();
  const attached = useAttachedBoardTask(props.requestId);
  const [expanded, setExpanded] = useState(false);
  const markdownStyles = useMarkdownPreviewStyles();

  if (attached === null || !props.requestId) return null;
  const kindStyle = attached.taskKind ? boardTaskKindBadgeClasses(attached.taskKind) : null;

  return (
    <View className="mx-1 mb-2 rounded-2xl border border-border-subtle bg-grouped-card px-3 py-2.5">
      <View className="flex-row items-center gap-2">
        <SymbolView name="rectangle.3.group" size={14} tintColorClassName="accent-icon-muted" />
        <Text className="shrink-0 font-mono text-xs text-foreground-muted">{attached.code}</Text>
        {attached.taskKind !== null && kindStyle !== null ? (
          <View className={cn("rounded px-1.5 py-0.5", kindStyle.container)}>
            <Text className={cn("font-t3-medium text-2xs", kindStyle.text)}>
              {boardTaskKindLabel(attached.taskKind, t)}
            </Text>
          </View>
        ) : null}
        <Text className="min-w-0 flex-1 font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {attached.title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? t("Hide details") : t("View details")}
          hitSlop={8}
          onPress={() => setExpanded((prev) => !prev)}
          className="px-1 py-0.5 active:opacity-70"
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Detach task")}
          hitSlop={8}
          onPress={() => detachBoardTaskFromDraft(props.requestId!)}
          className="px-1 py-0.5 active:opacity-70"
        >
          <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-muted" />
        </Pressable>
      </View>

      <View className="mt-1 flex-row items-center justify-between gap-2">
        <Text className="text-2xs text-foreground-muted">{t("Links to this task when sent")}</Text>
        {attached.attachments.length > 0 ? (
          <View className="flex-row items-center gap-1">
            <SymbolView name="paperclip" size={11} tintColorClassName="accent-icon-muted" />
            <Text className="text-2xs text-foreground-muted">
              {t("{count} attachments", { count: attached.attachments.length })}
            </Text>
          </View>
        ) : null}
      </View>

      {expanded ? (
        <View className="mt-2 max-h-48 border-t border-border-subtle pt-2">
          <SelectableMarkdownText
            markdown={buildBoardTaskBriefMarkdown(attached)}
            textStyle={markdownStyles.nativeTextStyle}
          />
        </View>
      ) : null}
    </View>
  );
}
