// fork: mobile draft and saved attachment strip for board tasks (photo, camera, file pickers + native preview).
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentId, ForkBoardAttachment } from "@t3tools/contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { Image, Pressable, ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useComposerCamera } from "../../features/threads/ComposerCamera";
import { useT } from "../../hooks/useT";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import type { ComposerMediaSource } from "../../lib/composerImages";
import type { MobileBoardDraftAttachment } from "./boardAttachmentUpload";

export function BoardAttachmentPickerRow(props: {
  readonly disabled?: boolean;
  readonly onPickMedia: (source: ComposerMediaSource) => void;
  readonly onPickFiles: () => void;
}) {
  const t = useT();
  const { camera, captureMedia } = useComposerCamera();
  return (
    <>
      {camera}
      <View className="flex-row flex-wrap items-center gap-2">
        <Chip
          size="small"
          icon="photo"
          label={t("Add attachment")}
          disabled={props.disabled}
          onPress={() => props.onPickMedia("library")}
        />
        <Chip
          size="small"
          icon="camera"
          label={t("Camera", undefined, "board")}
          disabled={props.disabled}
          onPress={() => props.onPickMedia({ captureMedia })}
        />
        <Chip
          size="small"
          icon="paperclip"
          label={t("File", undefined, "board")}
          disabled={props.disabled}
          onPress={props.onPickFiles}
        />
      </View>
    </>
  );
}

export function BoardDraftAttachmentsStrip(props: {
  readonly items: ReadonlyArray<MobileBoardDraftAttachment>;
  readonly onRemove: (localId: string) => void;
  readonly onRetry: (localId: string) => void;
}) {
  const t = useT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  if (props.items.length === 0) return null;

  return (
    <View className="gap-2">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
      >
        {props.items.map((item) => (
          <View
            key={item.localId}
            className={cn(
              "flex-row items-center gap-2 rounded-xl border px-2.5 py-2",
              item.status === "failed"
                ? "border-danger bg-danger/10"
                : "border-border-subtle bg-subtle",
            )}
          >
            {item.type === "image" && item.previewUri ? (
              <Image
                source={{ uri: item.previewUri }}
                className="size-10 rounded-lg bg-grouped-card"
              />
            ) : (
              <SymbolView name="doc.text" size={18} tintColorClassName="accent-icon-muted" />
            )}
            <View className="max-w-[150px] gap-0.5">
              <Text className="text-xs font-t3-medium text-foreground" numberOfLines={1}>
                {item.name}
              </Text>
              <Text className="font-mono text-2xs text-foreground-muted" numberOfLines={1}>
                {item.status === "uploading"
                  ? item.progress > 0 && item.progress < 1
                    ? `${Math.round(item.progress * 100)}%`
                    : t("Uploading…")
                  : item.status === "failed"
                    ? t("Upload failed")
                    : formatAttachmentSize(item.sizeBytes, messages, locale)}
              </Text>
            </View>
            {item.status === "uploading" ? (
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            ) : item.status === "failed" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Retry upload")}
                hitSlop={8}
                onPress={() => props.onRetry(item.localId)}
              >
                <SymbolView
                  name="arrow.clockwise"
                  size={15}
                  tintColorClassName="accent-danger-foreground"
                />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Remove attachment")}
              hitSlop={8}
              onPress={() => props.onRemove(item.localId)}
            >
              <SymbolView
                name="xmark.circle.fill"
                size={16}
                tintColorClassName="accent-icon-muted"
              />
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

export function BoardSavedAttachmentsList(props: {
  readonly environmentId: EnvironmentId | null;
  readonly attachments: ReadonlyArray<ForkBoardAttachment>;
  readonly editable?: boolean;
  readonly onRemove?: (attachmentId: string) => void;
}) {
  const t = useT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();

  if (props.attachments.length === 0) return null;

  const openPreview = (attachment: ForkBoardAttachment) => {
    if (props.environmentId === null) return;
    navigation.dispatch(
      StackActions.push("ThreadAttachment", {
        environmentId: String(props.environmentId),
        attachmentId: String(attachment.id),
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: String(attachment.sizeBytes),
      }),
    );
  };

  return (
    <ListSection>
      {props.attachments.map((attachment, index) => {
        const icon = attachment.type === "image" ? "photo" : "doc.text";
        const sizeLabel = formatAttachmentSize(attachment.sizeBytes, messages, locale);
        if (!props.editable || !props.onRemove) {
          return (
            <View key={attachment.id} className={index > 0 ? "border-t border-border-subtle" : ""}>
              <ListRow
                icon={icon}
                label={attachment.name}
                description={sizeLabel}
                onPress={() => openPreview(attachment)}
              />
            </View>
          );
        }
        return (
          <View
            key={attachment.id}
            className={cn(
              "flex-row items-center bg-grouped-card",
              index > 0 && "border-t border-border-subtle",
            )}
          >
            <RowPressable
              accessibilityRole="button"
              onPress={() => openPreview(attachment)}
              className="min-w-0 flex-1 bg-grouped-card"
            >
              <ListRowLayout icon={icon} label={attachment.name} description={sizeLabel} />
            </RowPressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Remove attachment")}
              hitSlop={8}
              onPress={() => props.onRemove?.(attachment.id)}
              className="pr-4 py-2 active:opacity-70"
            >
              <SymbolView name="trash" size={16} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </View>
        );
      })}
    </ListSection>
  );
}
