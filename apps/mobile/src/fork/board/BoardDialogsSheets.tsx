// fork: mobile sheets for Create Task, Archived Tasks, Board Smart Intake Settings, and Extract From Thread.
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FORK_BOARD_TASK_KINDS,
  inferForkBoardTaskKind,
  type EnvironmentId,
  type ForkBoardActiveStage,
  type ForkBoardExtractedCandidate,
  type ForkBoardExtractFromThreadMode,
  type ForkBoardExtractFromThreadResult,
  type ForkBoardPriority,
  type ForkBoardTaskKind,
  type ModelSelection,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useEffect, useEffectEvent, useState } from "react";
import { Pressable, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetPane } from "../../components/ui/SheetPane";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { useAtomCommand } from "../../state/use-atom-command";
import { BoardAttachmentPickerRow, BoardDraftAttachmentsStrip } from "./BoardAttachmentsSection";
import { useMobileBoardAttachmentUploads } from "./boardAttachmentUpload";
import { useOpenBoardTaskChat } from "./boardDraftLinkStore";
import { forkBoardCommands, useMasterBoardEnvironmentId, useProjectedBoard } from "./boardStore";
import {
  boardLaneLabel,
  boardPriorityLabel,
  boardTaskKindBadgeClasses,
  boardTaskKindLabel,
} from "./boardTaskMeta";

const NONE_OPTION = "__none__";
const AUTO_OPTION = "__auto__";

function alertFailure(
  title: string,
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  Dialog.alert(title, failure instanceof Error ? failure.message : String(failure));
}

export type BoardCreateTaskRouteParams = {
  readonly defaultStage?: ForkBoardActiveStage;
};

export function BoardCreateTaskSheet({
  route,
}: StaticScreenProps<BoardCreateTaskRouteParams | undefined>) {
  const t = useT();
  const navigation = useNavigation();
  const { masterEnvironmentId, projects, environments, canOperate } = useProjectedBoard();
  const { openTaskChat } = useOpenBoardTaskChat();
  const createTask = useAtomCommand(forkBoardCommands.createTask, { reportFailure: false });
  const uploads = useMobileBoardAttachmentUploads(masterEnvironmentId);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [stage, setStage] = useState<ForkBoardActiveStage>(route.params?.defaultStage ?? "todo");
  const [priority, setPriority] = useState<ForkBoardPriority>("medium");
  const [taskKind, setTaskKind] = useState<string>(AUTO_OPTION);
  const [projectKey, setProjectKey] = useState<string>(NONE_OPTION);
  const [preferredEnvId, setPreferredEnvId] = useState<string>(NONE_OPTION);
  const [submitting, setSubmitting] = useState(false);

  const combinedText = `${title}\n${description}`.trim();
  const inferredKind = combinedText.length > 0 ? inferForkBoardTaskKind(combinedText) : null;
  const canSave =
    canOperate &&
    masterEnvironmentId !== null &&
    title.trim().length > 0 &&
    !submitting &&
    !uploads.hasUploading;

  const handleClose = () => {
    uploads.clearItems();
    navigation.goBack();
  };

  const handleSubmit = async (startChatAfter: boolean) => {
    if (!canSave || masterEnvironmentId === null) return;
    if (uploads.hasFailed) {
      Dialog.alert(
        t("Attachments"),
        t("Some attachments failed to upload. Retry or remove them before saving."),
      );
      return;
    }
    if (startChatAfter && projectKey === NONE_OPTION) {
      Dialog.alert(t("Start chat"), t("Select a project first to start a chat"));
      return;
    }
    setSubmitting(true);
    const chosenProject =
      projectKey === NONE_OPTION
        ? null
        : (projects.find((project) => project.projectKey === projectKey) ?? null);
    const chosenEnv = preferredEnvId === NONE_OPTION ? null : (preferredEnvId as EnvironmentId);
    const explicitKind: ForkBoardTaskKind | undefined =
      taskKind !== AUTO_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
        ? (taskKind as ForkBoardTaskKind)
        : undefined;
    const readyAttachments = uploads.toReadyAttachments();

    const result = await createTask({
      environmentId: masterEnvironmentId,
      input: {
        title: title.trim(),
        description: description.trim(),
        stage,
        priority,
        ...(explicitKind !== undefined ? { taskKind: explicitKind } : {}),
        ...(readyAttachments.length > 0 ? { attachments: [...readyAttachments] } : {}),
        projectKey: chosenProject?.projectKey ?? null,
        projectLabel: chosenProject?.label ?? null,
        preferredEnvironmentId: chosenEnv,
        rawInput: description.trim() || title.trim(),
      },
    });
    setSubmitting(false);

    if (result._tag === "Success") {
      uploads.clearItems({ keepUploadedOnServer: true });
      navigation.goBack();
      if (startChatAfter) {
        openTaskChat({ task: result.value, masterEnvironmentId });
      }
      return;
    }
    alertFailure(t("New task"), result);
  };

  const kindLabel =
    taskKind !== AUTO_OPTION && FORK_BOARD_TASK_KINDS.includes(taskKind as ForkBoardTaskKind)
      ? boardTaskKindLabel(taskKind as ForkBoardTaskKind, t)
      : inferredKind !== null
        ? t("Auto · {type}", { type: boardTaskKindLabel(inferredKind, t) })
        : t("Auto type");
  const projectLabel =
    projectKey === NONE_OPTION
      ? t("Unassigned")
      : (projects.find((p) => p.projectKey === projectKey)?.label ?? t("Unassigned"));
  const envLabel =
    preferredEnvId === NONE_OPTION
      ? t("All hosts")
      : (environments.find((e) => e.environmentId === preferredEnvId)?.label ?? t("All hosts"));

  return (
    <SheetPane>
      <SheetHeader
        presentation="native"
        title={t("New task")}
        onCancel={handleClose}
        confirm={{
          label: t("Save"),
          disabled: !canSave,
          loading: submitting,
          onPress: () => void handleSubmit(false),
        }}
      />
      <ScreenContent>
        <SheetScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-4 px-5 pt-4 pb-8"
        >
          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-muted">{t("Title")}</Text>
            <AppTextInput
              autoFocus
              editable={!submitting}
              value={title}
              onChangeText={setTitle}
              placeholder={t("Describe what you want to do…")}
            />
          </View>

          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-muted">{t("Summary")}</Text>
            <AppTextInput
              multiline
              textAlignVertical="top"
              editable={!submitting}
              value={description}
              onChangeText={setDescription}
              placeholder={t("Jot down a task… (multi-line, images & files)")}
              className="min-h-28"
            />
          </View>

          <View className="flex-row flex-wrap gap-2">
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
                label={projectLabel}
                selected={projectKey !== NONE_OPTION}
              />
            </Menu>

            <Menu
              actions={[
                {
                  id: AUTO_OPTION,
                  title: t("Auto type"),
                  state: taskKind === AUTO_OPTION ? "on" : "off",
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
                label={kindLabel}
                selected={taskKind !== AUTO_OPTION}
              />
            </Menu>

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
                const value = nativeEvent.event;
                if (value === "todo" || value === "doing" || value === "done") setStage(value);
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
                const value = nativeEvent.event;
                if (value === "low" || value === "medium" || value === "high") setPriority(value);
              }}
            >
              <Chip
                trailingIcon="chevron.down"
                label={`${t("Priority")}: ${boardPriorityLabel(priority, t)}`}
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
                    state: (preferredEnvId === env.environmentId ? "on" : "off") as "on" | "off",
                  })),
                ]}
                onPressAction={({ nativeEvent }) => setPreferredEnvId(nativeEvent.event)}
              >
                <Chip
                  icon="desktopcomputer"
                  trailingIcon="chevron.down"
                  label={envLabel}
                  selected={preferredEnvId !== NONE_OPTION}
                />
              </Menu>
            ) : null}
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

          <View className="pt-2">
            <Button
              label={t("Save & start chat")}
              tone="primary"
              fullWidth
              disabled={!canSave || projectKey === NONE_OPTION}
              loading={submitting}
              onPress={() => void handleSubmit(true)}
            />
          </View>
        </SheetScrollView>
      </ScreenContent>
    </SheetPane>
  );
}

export function BoardArchiveSheet() {
  const t = useT();
  const navigation = useNavigation();
  const { masterEnvironmentId, projection, canOperate } = useProjectedBoard();
  const restoreTask = useAtomCommand(forkBoardCommands.restoreTask, { reportFailure: false });
  const archiveTask = useAtomCommand(forkBoardCommands.archiveTask, { reportFailure: false });
  const deleteTask = useAtomCommand(forkBoardCommands.deleteTask, { reportFailure: false });
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleRestore = async (taskId: string) => {
    if (masterEnvironmentId === null || !canOperate) return;
    setBusyId(taskId);
    const result = await restoreTask({
      environmentId: masterEnvironmentId,
      input: { taskId, stage: "todo" },
    });
    setBusyId(null);
    alertFailure(t("Restore to To do"), result);
  };

  const handleArchive = async (taskId: string) => {
    if (masterEnvironmentId === null || !canOperate) return;
    setBusyId(taskId);
    const result = await archiveTask({
      environmentId: masterEnvironmentId,
      input: { taskId },
    });
    setBusyId(null);
    alertFailure(t("Archive"), result);
  };

  const handleDelete = async (taskId: string) => {
    if (masterEnvironmentId === null || !canOperate) return;
    setBusyId(taskId);
    const result = await deleteTask({
      environmentId: masterEnvironmentId,
      input: { taskId },
    });
    setBusyId(null);
    alertFailure(t("Delete task"), result);
  };

  const totalCount = projection.archived.length + projection.olderDone.length;

  return (
    <SheetPane>
      <SheetHeader
        presentation="native"
        title={t("Archived tasks")}
        subtitle={String(totalCount)}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>
        <SheetScrollView contentContainerClassName="gap-5 px-5 pt-4 pb-8">
          {totalCount === 0 ? (
            <EmptyState variant="plain" title={t("No archived tasks yet.")} detail="" />
          ) : (
            <>
              {projection.olderDone.length > 0 ? (
                <View className="gap-2">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {t("Earlier completed")} ({projection.olderDone.length})
                  </Text>
                  {projection.olderDone.map((card) => {
                    const taskId = card.task?.id ?? card.key;
                    const busy = busyId === taskId;
                    return (
                      <View
                        key={card.key}
                        className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3.5"
                      >
                        <Pressable
                          onPress={() => {
                            navigation.goBack();
                            navigation.dispatch(
                              StackActions.push("BoardTaskDetail", { cardKey: card.key }),
                            );
                          }}
                          className="gap-1"
                        >
                          <Text className="font-mono text-xs text-foreground-muted">
                            {card.code}
                            {card.projectLabel ? ` · ${card.projectLabel}` : ""}
                          </Text>
                          <Text className="font-t3-medium text-sm text-foreground">
                            {card.title}
                          </Text>
                        </Pressable>
                        {canOperate ? (
                          <View className="flex-row gap-2">
                            <Button
                              size="compact"
                              label={t("Archive")}
                              disabled={busy}
                              onPress={() => void handleArchive(taskId)}
                            />
                            <Button
                              size="compact"
                              tone="text"
                              label={t("Restore to To do")}
                              disabled={busy}
                              onPress={() => void handleRestore(taskId)}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {projection.archived.length > 0 ? (
                <View className="gap-2">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {t("Archived tasks")} ({projection.archived.length})
                  </Text>
                  {projection.archived.map((card) => {
                    const taskId = card.task?.id ?? card.key;
                    const busy = busyId === taskId;
                    return (
                      <View
                        key={card.key}
                        className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3.5"
                      >
                        <Text className="font-mono text-xs text-foreground-muted">
                          {card.code}
                          {card.projectLabel ? ` · ${card.projectLabel}` : ""}
                        </Text>
                        <Text className="font-t3-medium text-sm text-foreground">{card.title}</Text>
                        {canOperate ? (
                          <View className="flex-row gap-2">
                            <Button
                              size="compact"
                              label={t("Restore to To do")}
                              disabled={busy}
                              onPress={() => void handleRestore(taskId)}
                            />
                            <Button
                              size="compact"
                              tone="danger"
                              label={t("Delete task")}
                              disabled={busy}
                              onPress={() => void handleDelete(taskId)}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </>
          )}
        </SheetScrollView>
      </ScreenContent>
    </SheetPane>
  );
}

const AUTO_MODEL_VALUE = "__auto__";

function encodeModelValue(selection: ModelSelection | null): string {
  return selection ? `${selection.instanceId}::${selection.model}` : AUTO_MODEL_VALUE;
}

function decodeModelValue(value: string): ModelSelection | null {
  if (!value || value === AUTO_MODEL_VALUE) return null;
  const sep = value.indexOf("::");
  if (sep <= 0) return null;
  return {
    instanceId: value.slice(0, sep) as ProviderInstanceId,
    model: value.slice(sep + 2),
  };
}

export function BoardIntakeSettingsSheet() {
  const t = useT();
  const navigation = useNavigation();
  const { masterEnvironmentId, intakeSettings, canOperate } = useProjectedBoard();
  const serverConfig = useEnvironmentServerConfig(masterEnvironmentId);
  const updateIntakeSettings = useAtomCommand(forkBoardCommands.updateIntakeSettings, {
    reportFailure: false,
  });

  const [modelValue, setModelValue] = useState(
    encodeModelValue(intakeSettings.helperModelSelection),
  );
  const [saving, setSaving] = useState(false);

  const modelOptions: Array<{ readonly value: string; readonly label: string }> = [];
  for (const provider of serverConfig?.providers ?? []) {
    if (!provider.enabled || !provider.installed) continue;
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      modelOptions.push({
        value: `${provider.instanceId}::${model.slug}`,
        label: `${provider.displayName ?? provider.instanceId} · ${model.name || model.slug}`,
      });
    }
  }

  const handleSave = async () => {
    if (masterEnvironmentId === null || !canOperate || saving) return;
    setSaving(true);
    const result = await updateIntakeSettings({
      environmentId: masterEnvironmentId,
      input: { helperModelSelection: decodeModelValue(modelValue) },
    });
    setSaving(false);
    if (result._tag === "Success") {
      navigation.goBack();
    } else {
      alertFailure(t("Board smart intake"), result);
    }
  };

  return (
    <SheetPane>
      <SheetHeader
        presentation="native"
        title={t("Board smart intake")}
        onCancel={() => navigation.goBack()}
        confirm={{
          label: t("Save"),
          disabled: saving || masterEnvironmentId === null || !canOperate,
          loading: saving,
          onPress: () => void handleSave(),
        }}
      />
      <ScreenContent>
        <SheetScrollView contentContainerClassName="gap-3 px-5 pt-4 pb-8">
          <ListSection
            title={t("Helper model")}
            footer={t("Used for quick-capture organizing and chat todo extraction.")}
          >
            {[
              { value: AUTO_MODEL_VALUE, label: t("Auto pick fastest model") },
              ...modelOptions,
            ].map((option, index) => (
              <ListChoiceRow
                key={option.value}
                label={option.label}
                selected={modelValue === option.value}
                separated={index > 0}
                onPress={() => setModelValue(option.value)}
              />
            ))}
          </ListSection>
        </SheetScrollView>
      </ScreenContent>
    </SheetPane>
  );
}

export type BoardExtractFromThreadRouteParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly mode: ForkBoardExtractFromThreadMode;
};

interface EditableCandidate {
  readonly id: string;
  readonly selected: boolean;
  readonly title: string;
  readonly item: ForkBoardExtractedCandidate;
}

export function BoardExtractFromThreadSheet({
  route,
}: StaticScreenProps<BoardExtractFromThreadRouteParams>) {
  const t = useT();
  const navigation = useNavigation();
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const rawProjects = useProjects();
  const groupingSettings = useMobileProjectGroupingSettings();
  const extractFromThread = useAtomCommand(forkBoardCommands.extractFromThread, {
    reportFailure: false,
  });
  const batchCreateTasks = useAtomCommand(forkBoardCommands.batchCreateTasks, {
    reportFailure: false,
  });

  const { environmentId, threadId, mode } = route.params;
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<ForkBoardExtractFromThreadResult | null>(null);
  const [candidates, setCandidates] = useState<ReadonlyArray<EditableCandidate>>([]);
  const [submitting, setSubmitting] = useState(false);

  const runExtraction = useEffectEvent(
    (envId: EnvironmentId, tid: ThreadId, m: ForkBoardExtractFromThreadMode) =>
      extractFromThread({
        environmentId: envId,
        input: { threadId: tid, mode: m },
      }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs extraction RPC once when sheet opens for the route params
  useEffect(() => {
    let active = true;
    void runExtraction(environmentId as EnvironmentId, threadId as ThreadId, mode).then(
      (response) => {
        if (!active) return;
        setLoading(false);
        if (response._tag === "Success") {
          setResult(response.value);
          setCandidates(
            response.value.items.map((item, index) => ({
              id: `cand-${index}`,
              selected: true,
              title: item.title,
              item,
            })),
          );
        } else if (!isAtomCommandInterrupted(response)) {
          const failure = squashAtomCommandFailure(response);
          setErrorMessage(failure instanceof Error ? failure.message : String(failure));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [environmentId, threadId, mode]);

  const selectedItems = candidates.filter(
    (entry) => entry.selected && entry.title.trim().length > 0,
  );

  const handleConfirm = async () => {
    if (!result || masterEnvironmentId === null || selectedItems.length === 0 || submitting) return;
    setSubmitting(true);
    let projectKey = result.projectKey;
    let projectLabel = result.projectLabel;
    if (result.projectKey) {
      const physical = rawProjects.find(
        (project) =>
          project.environmentId === result.sourceEnvironmentId && project.id === result.projectKey,
      );
      if (physical) {
        projectKey = deriveLogicalProjectKeyFromSettings(physical, groupingSettings);
        projectLabel = physical.title;
      }
    }

    const createResult = await batchCreateTasks({
      environmentId: masterEnvironmentId,
      input: {
        tasks: selectedItems.map((entry) => ({
          title: entry.title.trim(),
          description: entry.item.description,
          stage: "todo" as const,
          projectKey,
          projectLabel,
          preferredEnvironmentId: result.sourceEnvironmentId,
          priority: entry.item.priority,
          ...(entry.item.taskKind !== undefined ? { taskKind: entry.item.taskKind } : {}),
          rawInput: entry.item.rawInput || entry.item.description,
          confirmedScope: entry.item.confirmedScope,
          constraints: entry.item.constraints,
          acceptance: [...entry.item.acceptance],
          sourceEnvironmentId: result.sourceEnvironmentId,
          sourceThreadId: result.sourceThreadId,
        })),
      },
    });
    setSubmitting(false);
    if (createResult._tag === "Success") {
      navigation.goBack();
    } else {
      alertFailure(t("Add to Todo ({count})", { count: selectedItems.length }), createResult);
    }
  };

  return (
    <SheetPane>
      <SheetHeader
        presentation="native"
        title={mode === "split" ? t("Split into tasks") : t("Extract todos from chat")}
        onCancel={() => navigation.goBack()}
        confirm={{
          label: t("Add to Todo ({count})", { count: selectedItems.length }),
          disabled:
            loading || submitting || selectedItems.length === 0 || masterEnvironmentId === null,
          loading: submitting,
          onPress: () => void handleConfirm(),
        }}
      />
      <ScreenContent>
        <SheetScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-3 px-5 pt-4 pb-8"
        >
          {loading ? (
            <View className="items-center gap-3 py-12">
              <AppActivityIndicator colorClassName="accent-primary" />
              <Text className="text-sm text-foreground-muted">{t("Analyzing this chat…")}</Text>
            </View>
          ) : errorMessage !== null ? (
            <EmptyState variant="plain" title={errorMessage} detail="" />
          ) : candidates.length === 0 ? (
            <EmptyState
              variant="plain"
              title={
                mode === "split"
                  ? t("Could not find a splittable plan or requirement in this chat.")
                  : t("No unimplemented follow-up todos were found in this chat.")
              }
              detail=""
            />
          ) : (
            candidates.map((entry) => {
              const kind = entry.item.taskKind ?? null;
              const kindStyle = kind ? boardTaskKindBadgeClasses(kind) : null;
              return (
                <View
                  key={entry.id}
                  className="gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3.5"
                >
                  <View className="flex-row items-center gap-2.5">
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: entry.selected }}
                      hitSlop={8}
                      onPress={() =>
                        setCandidates((prev) =>
                          prev.map((item) =>
                            item.id === entry.id ? { ...item, selected: !item.selected } : item,
                          ),
                        )
                      }
                    >
                      <SymbolView
                        name={entry.selected ? "checkmark.circle.fill" : "circle"}
                        size={22}
                        tintColorClassName={entry.selected ? "accent-primary" : "accent-icon-muted"}
                      />
                    </Pressable>
                    <AppTextInput
                      value={entry.title}
                      onChangeText={(nextTitle) =>
                        setCandidates((prev) =>
                          prev.map((item) =>
                            item.id === entry.id ? { ...item, title: nextTitle } : item,
                          ),
                        )
                      }
                      className="min-h-10 flex-1 rounded-xl px-3 py-2 font-t3-medium text-sm"
                    />
                    {kind !== null && kindStyle !== null ? (
                      <View className={cn("rounded-md px-2 py-0.5", kindStyle.container)}>
                        <Text className={cn("font-t3-medium text-xs", kindStyle.text)}>
                          {boardTaskKindLabel(kind, t)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  {entry.item.description ? (
                    <Text className="pl-8 text-xs leading-relaxed text-foreground-muted">
                      {entry.item.description}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </SheetScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
