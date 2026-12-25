// fork: mobile quick-capture sheet (multi-line text, camera/photo/file attachments, auto project & task kind).
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FORK_BOARD_TASK_KINDS,
  inferForkBoardTaskKind,
  type EnvironmentId,
  type ForkBoardTaskKind,
} from "@t3tools/contracts";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetPane } from "../../components/ui/SheetPane";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useT } from "../../hooks/useT";
import { useAtomCommand } from "../../state/use-atom-command";
import { BoardAttachmentPickerRow, BoardDraftAttachmentsStrip } from "./BoardAttachmentsSection";
import { useMobileBoardAttachmentUploads } from "./boardAttachmentUpload";
import { forkBoardCommands, useProjectedBoard } from "./boardStore";
import { boardTaskKindLabel } from "./boardTaskMeta";

const AUTO_VALUE = "__auto__";

export type BoardQuickCaptureRouteParams = {
  readonly projectKey?: string | null;
  readonly environmentId?: string | null;
};

export function BoardQuickCaptureSheet({
  route,
}: StaticScreenProps<BoardQuickCaptureRouteParams | undefined>) {
  const t = useT();
  const navigation = useNavigation();
  const { masterEnvironmentId, projects, canOperate } = useProjectedBoard();
  const quickCapture = useAtomCommand(forkBoardCommands.quickCapture, { reportFailure: false });
  const uploads = useMobileBoardAttachmentUploads(masterEnvironmentId);

  const [text, setText] = useState("");
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>(
    route.params?.projectKey ?? AUTO_VALUE,
  );
  const [selectedTaskKind, setSelectedTaskKind] = useState<string>(AUTO_VALUE);
  const [submitting, setSubmitting] = useState(false);

  const trimmed = text.trim();
  const chosenProject =
    selectedProjectKey === AUTO_VALUE
      ? null
      : (projects.find((project) => project.projectKey === selectedProjectKey) ?? null);
  const explicitKind: ForkBoardTaskKind | null =
    selectedTaskKind !== AUTO_VALUE &&
    FORK_BOARD_TASK_KINDS.includes(selectedTaskKind as ForkBoardTaskKind)
      ? (selectedTaskKind as ForkBoardTaskKind)
      : null;
  const inferredKind = trimmed.length > 0 ? inferForkBoardTaskKind(trimmed) : null;
  const effectiveKind = explicitKind ?? inferredKind;

  const hasContent = trimmed.length > 0 || uploads.items.length > 0;
  const canSubmit =
    canOperate &&
    masterEnvironmentId !== null &&
    hasContent &&
    !submitting &&
    !uploads.hasUploading;

  const handleClose = () => {
    uploads.clearItems();
    navigation.goBack();
  };

  const handleCapture = async () => {
    if (!canSubmit || masterEnvironmentId === null) return;
    if (uploads.hasFailed) {
      Dialog.alert(
        t("Attachments"),
        t("Some attachments failed to upload. Retry or remove them before saving."),
      );
      return;
    }
    setSubmitting(true);
    const readyAttachments = uploads.toReadyAttachments();
    const preferredEnv = route.params?.environmentId
      ? (route.params.environmentId as EnvironmentId)
      : null;
    const result = await quickCapture({
      environmentId: masterEnvironmentId,
      input: {
        rawText: trimmed,
        ...(chosenProject !== null
          ? { projectKey: chosenProject.projectKey, projectLabel: chosenProject.label }
          : {}),
        ...(preferredEnv !== null ? { preferredEnvironmentId: preferredEnv } : {}),
        ...(explicitKind !== null ? { taskKind: explicitKind } : {}),
        ...(readyAttachments.length > 0 ? { attachments: [...readyAttachments] } : {}),
        knownProjects: projects.slice(0, 120).map((project) => ({
          projectKey: project.projectKey,
          label: project.label,
        })),
      },
    });
    setSubmitting(false);
    if (result._tag === "Success") {
      uploads.clearItems({ keepUploadedOnServer: true });
      navigation.goBack();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(t("Capture"), failure instanceof Error ? failure.message : String(failure));
    }
  };

  const kindLabel =
    explicitKind !== null
      ? boardTaskKindLabel(explicitKind, t)
      : effectiveKind !== null
        ? t("Auto · {type}", { type: boardTaskKindLabel(effectiveKind, t) })
        : t("Auto type");

  return (
    <SheetPane>
      <SheetHeader
        presentation="native"
        title={t("Capture")}
        onCancel={handleClose}
        confirm={{
          label: t("Capture"),
          disabled: !canSubmit,
          loading: submitting,
          onPress: () => void handleCapture(),
        }}
      />
      <ScreenContent>
        <SheetScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-4 px-5 pt-4 pb-8"
        >
          <AppTextInput
            autoFocus
            multiline
            textAlignVertical="top"
            editable={!submitting}
            value={text}
            onChangeText={setText}
            placeholder={t("Jot down a task… (multi-line, images & files)")}
            className="min-h-32"
          />

          <View className="flex-row flex-wrap items-center gap-2">
            <Menu
              actions={[
                {
                  id: AUTO_VALUE,
                  title: t("Auto-match project"),
                  state: selectedProjectKey === AUTO_VALUE ? "on" : "off",
                },
                ...projects.map((project) => ({
                  id: project.projectKey,
                  title: project.label,
                  state: (selectedProjectKey === project.projectKey ? "on" : "off") as "on" | "off",
                })),
              ]}
              onPressAction={({ nativeEvent }) => setSelectedProjectKey(nativeEvent.event)}
            >
              <Chip
                icon="folder"
                trailingIcon="chevron.down"
                label={chosenProject ? chosenProject.label : t("Auto-match project")}
                selected={chosenProject !== null}
              />
            </Menu>

            <Menu
              actions={[
                {
                  id: AUTO_VALUE,
                  title: t("Auto type"),
                  state: selectedTaskKind === AUTO_VALUE ? "on" : "off",
                },
                ...FORK_BOARD_TASK_KINDS.map((kind) => ({
                  id: kind,
                  title: boardTaskKindLabel(kind, t),
                  state: (selectedTaskKind === kind ? "on" : "off") as "on" | "off",
                })),
              ]}
              onPressAction={({ nativeEvent }) => setSelectedTaskKind(nativeEvent.event)}
            >
              <Chip
                icon="tag"
                trailingIcon="chevron.down"
                label={kindLabel}
                selected={explicitKind !== null}
              />
            </Menu>
          </View>

          <BoardAttachmentPickerRow
            disabled={submitting}
            onPickMedia={(source) => void uploads.pickMedia(source)}
            onPickFiles={() => void uploads.pickFiles()}
          />

          <BoardDraftAttachmentsStrip
            items={uploads.items}
            onRemove={uploads.removeItem}
            onRetry={uploads.retryItem}
          />

          <Text className="text-xs text-foreground-muted">
            {t("Added to Todo, organizing in background…")}
          </Text>
        </SheetScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
