// fork: mobile Bot-scoped scheduled tasks screen powered by native ScheduledTaskService.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { weekdayShortLabel } from "@t3tools/client-runtime/weekday-label";
import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  reportedScheduledRunStatus,
  scheduledTaskThreadMode,
  type ModelSelection,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertSchedule,
  type ThreadId,
} from "@t3tools/contracts";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppBar, type AppBarAction } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import {
  formatNextScheduledTaskRun,
  formatScheduledTaskInterval,
} from "../../features/settings/scheduledTaskPresentation";
import { useT } from "../../hooks/useT";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  forkBoardCommands,
  refreshForkBotState,
  useBotScheduledTasks,
  useForkBotState,
  useMasterBoardEnvironmentId,
} from "../board/boardStore";
import { formatBotModelSelectionLabel, openBotModelPicker } from "./botModelPickerStore";

type BotScheduleMode = "fixed_time" | "interval" | "once";

const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

const STATUS_DOT_CLASS: Record<ReturnType<typeof reportedScheduledRunStatus>, string> = {
  never: "bg-foreground-muted/35",
  running: "bg-sky-500",
  queued: "bg-amber-400",
  succeeded: "bg-emerald-500",
  failed: "bg-red-500",
};

function defaultOnceIso(): string {
  const next = new Date(Date.now() + 60 * 60 * 1000);
  next.setSeconds(0, 0);
  return next.toISOString();
}

function parseRunAtDate(runAt: string): Date {
  const parsed = new Date(runAt);
  return Number.isNaN(parsed.getTime()) ? new Date(defaultOnceIso()) : parsed;
}

function timeOfDayToDate(timeOfDay: string): Date {
  const [hoursText, minutesText] = timeOfDay.split(":");
  const hours = Number(hoursText);
  const minutes = Number(minutesText);
  const value = new Date();
  value.setHours(Number.isFinite(hours) ? hours : 9, Number.isFinite(minutes) ? minutes : 0, 0, 0);
  return value;
}

function alertFailure(
  title: string,
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  Dialog.alert(title, failure instanceof Error ? failure.message : String(failure));
}

interface DraftSchedule {
  readonly editingId: ScheduledTaskId | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: BotScheduleMode;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlyArray<number>;
  readonly intervalMinutes: string;
  readonly runAt: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly boundThreadId: ThreadId | null;
  readonly modelSelection: ModelSelection | null;
}

function defaultDraft(activeThreadId: ThreadId | null): DraftSchedule {
  return {
    editingId: null,
    title: "",
    prompt: "",
    enabled: true,
    scheduleMode: "fixed_time",
    timeOfDay: "09:00",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    intervalMinutes: "60",
    runAt: defaultOnceIso(),
    threadMode: "new_thread",
    boundThreadId: activeThreadId,
    modelSelection: null,
  };
}

function taskToDraft(task: ScheduledTask): DraftSchedule {
  const mode: BotScheduleMode =
    task.schedule.type === "interval"
      ? "interval"
      : task.schedule.type === "once"
        ? "once"
        : "fixed_time";
  const weekdays =
    task.schedule.type === "fixed_time" &&
    task.schedule.weekdays !== undefined &&
    task.schedule.weekdays.length > 0
      ? [...task.schedule.weekdays]
      : [0, 1, 2, 3, 4, 5, 6];
  const parsedRunAt = task.schedule.type === "once" ? new Date(task.schedule.runAt) : null;
  return {
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode: mode,
    timeOfDay: task.schedule.type === "fixed_time" ? task.schedule.timeOfDay : "09:00",
    weekdays,
    intervalMinutes:
      task.schedule.type === "interval"
        ? String(Math.max(1, Math.round(task.schedule.everyMs / 60_000)))
        : "60",
    runAt:
      parsedRunAt && !Number.isNaN(parsedRunAt.getTime())
        ? parsedRunAt.toISOString()
        : defaultOnceIso(),
    threadMode: scheduledTaskThreadMode(task),
    boundThreadId: task.threadId,
    modelSelection: task.modelSelection,
  };
}

function formatBotScheduleSummary(
  task: ScheduledTask,
  locale: string,
  messages: ReturnType<typeof useMessages>,
): string {
  if (task.schedule.type === "interval") {
    return formatScheduledTaskInterval(task.schedule.everyMs, messages);
  }
  if (task.schedule.type === "once") {
    const date = new Date(task.schedule.runAt);
    return Number.isNaN(date.getTime()) ? task.schedule.runAt : date.toLocaleString(locale);
  }
  if (task.schedule.type !== "fixed_time") {
    return "";
  }
  const days = task.schedule.weekdays;
  if (!days || days.length === 0 || days.length === 7) {
    return task.schedule.timeOfDay;
  }
  const labels = days.map((day) => weekdayShortLabel(day, locale)).join(" ");
  return `${labels} · ${task.schedule.timeOfDay}`;
}

export function BotSchedulesScreen() {
  const t = useT();
  const locale = useLocale();
  const messages = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const nowMs = useNowMinuteMs();

  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { state: botState } = useForkBotState(masterEnvironmentId);
  const serverConfig = useEnvironmentServerConfig(masterEnvironmentId);
  const bot = botState?.bot ?? null;
  const activeThreadId = bot?.activeThreadId ?? null;

  const { tasks, loading, canOperate } = useBotScheduledTasks(
    masterEnvironmentId,
    bot?.projectId ?? null,
  );

  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    reportFailure: false,
  });
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    reportFailure: false,
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    reportFailure: false,
  });
  const ensureBotProject = useAtomCommand(forkBoardCommands.updateBotProfile, {
    reportFailure: false,
  });

  const [draft, setDraft] = useState<DraftSchedule | null>(null);
  const [timePickerOpen, setTimePickerOpen] = useState(false);
  const [runAtPicker, setRunAtPicker] = useState<"date" | "time" | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const openNewDraft = (preset?: Partial<DraftSchedule>) => {
    setTimePickerOpen(false);
    setRunAtPicker(null);
    setDraft({ ...defaultDraft(activeThreadId), ...preset });
  };

  const closeDraft = () => {
    setTimePickerOpen(false);
    setRunAtPicker(null);
    setDraft(null);
  };

  const buildSchedule = (current: DraftSchedule): ScheduledTaskUpsertSchedule | null => {
    if (current.scheduleMode === "interval") {
      const minutes = Number(current.intervalMinutes);
      if (!Number.isFinite(minutes) || minutes < 1) return null;
      const everyMs = Math.max(MIN_SCHEDULED_TASK_INTERVAL_MS, Math.round(minutes * 60_000));
      return { type: "interval", everyMs };
    }
    if (current.scheduleMode === "once") {
      const parsed = new Date(current.runAt);
      if (!current.runAt || Number.isNaN(parsed.getTime())) return null;
      return { type: "once", runAt: parsed.toISOString() };
    }
    if (!/^\d{2}:\d{2}$/.test(current.timeOfDay)) return null;
    const uniqueDays = [...new Set(current.weekdays)].sort((a, b) => a - b);
    const allDays = uniqueDays.length === 0 || uniqueDays.length === 7;
    return {
      type: "fixed_time",
      timeOfDay: current.timeOfDay,
      ...(allDays ? {} : { weekdays: uniqueDays }),
    };
  };

  const resolvedFallbackModel = resolveBotDefaultModel(
    serverConfig?.providers ?? [],
    bot?.modelSelection ?? null,
    serverConfig?.settings.defaultModelSelection ?? null,
  );

  const handleSaveDraft = async () => {
    if (draft === null || masterEnvironmentId === null || !canOperate || saving) return;
    const title = draft.title.trim();
    const prompt = draft.prompt.trim();
    const schedule = buildSchedule(draft);
    const modelSelection = draft.modelSelection ?? resolvedFallbackModel;
    if (!title || !prompt || schedule === null || modelSelection === null) {
      Dialog.alert(t("Bot scheduled tasks"), t("Please complete schedule settings"));
      return;
    }

    setSaving(true);
    let projectId: ProjectId | null = bot?.projectId ?? null;
    if (projectId === null) {
      const ensured = await ensureBotProject({
        environmentId: masterEnvironmentId,
        input: bot ? { botId: bot.id } : {},
      });
      if (ensured._tag !== "Success") {
        setSaving(false);
        alertFailure(t("Bot scheduled tasks"), ensured);
        return;
      }
      projectId = ensured.value.bot.projectId;
      refreshForkBotState(masterEnvironmentId);
    }
    if (projectId === null) {
      setSaving(false);
      Dialog.alert(t("Bot scheduled tasks"), t("Bot workspace is not ready yet"));
      return;
    }

    const bindThreadId =
      draft.threadMode === "new_thread" ? null : (draft.boundThreadId ?? activeThreadId ?? null);
    const result = await upsertTask({
      environmentId: masterEnvironmentId,
      input: {
        ...(draft.editingId !== null ? { id: draft.editingId, requireExisting: true } : {}),
        title,
        prompt,
        enabled: draft.enabled,
        schedule,
        projectId,
        ...(bindThreadId !== null
          ? { threadId: bindThreadId }
          : draft.editingId !== null && draft.threadMode === "new_thread"
            ? { unbindThread: true }
            : {}),
        threadMode: draft.threadMode,
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "auto",
        interactionMode: "default",
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      closeDraft();
    } else {
      alertFailure(t("Bot scheduled tasks"), result);
    }
  };

  const handleToggleEnabled = async (task: ScheduledTask, enabled: boolean) => {
    if (masterEnvironmentId === null || busyTaskId !== null || !canOperate) return;
    setBusyTaskId(task.id);
    const result = await setTaskEnabled({
      environmentId: masterEnvironmentId,
      input: { id: task.id, enabled },
    });
    setBusyTaskId(null);
    alertFailure(t("Bot scheduled tasks"), result);
  };

  const handleRunNow = async (task: ScheduledTask) => {
    if (masterEnvironmentId === null || busyTaskId !== null || !canOperate) return;
    setBusyTaskId(task.id);
    const result = await runTaskNow({
      environmentId: masterEnvironmentId,
      input: { id: task.id },
    });
    setBusyTaskId(null);
    if (result._tag === "Success") {
      Dialog.alert(task.title, t("Bot scheduled task triggered"));
    } else {
      alertFailure(t("Bot scheduled tasks"), result);
    }
  };

  const handleDelete = (task: ScheduledTask) => {
    if (masterEnvironmentId === null || busyTaskId !== null || !canOperate) return;
    void Dialog.confirm({
      title: t("Delete"),
      message: task.title,
      confirmText: t("Delete"),
      destructive: true,
      onConfirm: () => {
        setBusyTaskId(task.id);
        void deleteTask({
          environmentId: masterEnvironmentId,
          input: { id: task.id },
        }).then((result) => {
          setBusyTaskId(null);
          alertFailure(t("Bot scheduled tasks"), result);
        });
      },
    });
  };

  const toggleWeekday = (day: number) => {
    if (draft === null) return;
    const exists = draft.weekdays.includes(day);
    const next = exists ? draft.weekdays.filter((item) => item !== day) : [...draft.weekdays, day];
    setDraft({ ...draft, weekdays: next.length === 0 ? [day] : next });
  };

  const appBarActions: AppBarAction[] =
    draft === null && canOperate && masterEnvironmentId !== null
      ? [
          {
            accessibilityLabel: t("New schedule"),
            icon: "plus",
            onPress: () => openNewDraft(),
          },
        ]
      : [];

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={
          draft !== null
            ? draft.editingId !== null
              ? t("Edit scheduled task")
              : t("New Bot schedule")
            : t("Bot scheduled tasks")
        }
        onBack={() => {
          if (draft !== null) closeDraft();
          else navigation.goBack();
        }}
        actions={appBarActions}
      />

      <ScreenContent>
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-4 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 28 }}
        >
          {draft !== null ? (
            <View className="gap-4">
              <View className="gap-1.5">
                <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
                  {t("Title")}
                </Text>
                <AppTextInput
                  value={draft.title}
                  onChangeText={(title) => setDraft({ ...draft, title })}
                  placeholder={t("Daily board briefing")}
                />
              </View>

              <View className="gap-1.5">
                <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
                  {t("Prompt for Bot")}
                </Text>
                <AppTextInput
                  value={draft.prompt}
                  onChangeText={(prompt) => setDraft({ ...draft, prompt })}
                  placeholder={t("Ask Bot anything…")}
                  multiline
                  textAlignVertical="top"
                  className="min-h-28 text-sm"
                />
              </View>

              <ListSection title={t("Frequency")}>
                <View className="px-4 py-3">
                  <SegmentedControl
                    variant="card"
                    options={[
                      { value: "fixed_time" as const, label: t("Daily or weekly") },
                      { value: "interval" as const, label: t("Interval") },
                      { value: "once" as const, label: t("One-time") },
                    ]}
                    selected={draft.scheduleMode}
                    onSelect={(scheduleMode) => {
                      setTimePickerOpen(false);
                      setRunAtPicker(null);
                      setDraft({ ...draft, scheduleMode });
                    }}
                  />
                </View>

                {draft.scheduleMode === "fixed_time" ? (
                  <>
                    <View className="border-t border-border-subtle">
                      <ListRow
                        label={t("Time of day")}
                        detail={draft.timeOfDay}
                        onPress={() => setTimePickerOpen((open) => !open)}
                      />
                    </View>
                    {timePickerOpen ? (
                      <DateTimePicker
                        value={timeOfDayToDate(draft.timeOfDay)}
                        mode="time"
                        display={Platform.OS === "ios" ? "spinner" : "default"}
                        onDismiss={() => setTimePickerOpen(false)}
                        onValueChange={(_, selected) => {
                          if (Platform.OS === "android") setTimePickerOpen(false);
                          const timeOfDay = `${String(selected.getHours()).padStart(2, "0")}:${String(selected.getMinutes()).padStart(2, "0")}`;
                          setDraft((current) => (current ? { ...current, timeOfDay } : null));
                        }}
                      />
                    ) : null}
                    <View className="flex-row flex-wrap gap-1.5 border-t border-border-subtle px-4 py-3">
                      {ALL_WEEKDAYS.map((day) => {
                        const active = draft.weekdays.includes(day);
                        return (
                          <Chip
                            key={day}
                            label={weekdayShortLabel(day, locale)}
                            selected={active}
                            onPress={() => toggleWeekday(day)}
                          />
                        );
                      })}
                    </View>
                  </>
                ) : draft.scheduleMode === "interval" ? (
                  <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
                    <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                      {t("Every (minutes)")}
                    </Text>
                    <AppTextInput
                      value={draft.intervalMinutes}
                      onChangeText={(intervalMinutes) => setDraft({ ...draft, intervalMinutes })}
                      keyboardType="number-pad"
                      placeholder="60"
                    />
                  </View>
                ) : (
                  (() => {
                    const runAtDate = parseRunAtDate(draft.runAt);
                    return (
                      <>
                        <View className="border-t border-border-subtle">
                          <ListRow
                            label={t("Run at")}
                            detail={runAtDate.toLocaleDateString(locale)}
                            onPress={() =>
                              setRunAtPicker((open) => (open === "date" ? null : "date"))
                            }
                          />
                        </View>
                        {runAtPicker === "date" ? (
                          <DateTimePicker
                            value={runAtDate}
                            mode="date"
                            display={Platform.OS === "ios" ? "spinner" : "default"}
                            onDismiss={() => setRunAtPicker(null)}
                            onValueChange={(_, selected) => {
                              if (Platform.OS === "android") setRunAtPicker(null);
                              setDraft((current) =>
                                current ? { ...current, runAt: selected.toISOString() } : null,
                              );
                            }}
                          />
                        ) : null}
                        <View className="border-t border-border-subtle">
                          <ListRow
                            label={t("Time of day")}
                            detail={runAtDate.toLocaleTimeString(locale, {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                            onPress={() =>
                              setRunAtPicker((open) => (open === "time" ? null : "time"))
                            }
                          />
                        </View>
                        {runAtPicker === "time" ? (
                          <DateTimePicker
                            value={runAtDate}
                            mode="time"
                            display={Platform.OS === "ios" ? "spinner" : "default"}
                            onDismiss={() => setRunAtPicker(null)}
                            onValueChange={(_, selected) => {
                              if (Platform.OS === "android") setRunAtPicker(null);
                              setDraft((current) =>
                                current ? { ...current, runAt: selected.toISOString() } : null,
                              );
                            }}
                          />
                        ) : null}
                      </>
                    );
                  })()
                )}
              </ListSection>

              <View className="gap-2">
                <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
                  {t("Topic delivery")}
                </Text>
                <Menu
                  actions={[
                    {
                      id: "new_thread",
                      title: t("New topic each run"),
                      state: draft.threadMode === "new_thread" ? "on" : "off",
                    },
                    {
                      id: "continue",
                      title: t("Continue current topic"),
                      state: draft.threadMode === "continue" ? "on" : "off",
                    },
                    {
                      id: "fresh_session",
                      title: t("Same topic, fresh context"),
                      state: draft.threadMode === "fresh_session" ? "on" : "off",
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    const value = nativeEvent.event;
                    if (
                      value === "new_thread" ||
                      value === "continue" ||
                      value === "fresh_session"
                    ) {
                      setDraft({ ...draft, threadMode: value });
                    }
                  }}
                >
                  <Chip
                    trailingIcon="chevron.down"
                    label={
                      draft.threadMode === "continue"
                        ? t("Continue current topic")
                        : draft.threadMode === "fresh_session"
                          ? t("Same topic, fresh context")
                          : t("New topic each run")
                    }
                  />
                </Menu>
              </View>

              <ListSection title={t("Default model")}>
                <ListRow
                  icon="slider.horizontal.3"
                  label={formatBotModelSelectionLabel(
                    draft.modelSelection ?? resolvedFallbackModel,
                    serverConfig,
                    t("Select a model"),
                  )}
                  onPress={() => {
                    if (masterEnvironmentId === null) return;
                    openBotModelPicker({
                      environmentId: masterEnvironmentId,
                      selectedModel: draft.modelSelection ?? resolvedFallbackModel,
                      onChange: (modelSelection) =>
                        setDraft((current) => (current ? { ...current, modelSelection } : null)),
                    });
                    navigation.dispatch(StackActions.push("BotModelPicker"));
                  }}
                />
                {draft.modelSelection !== null ? (
                  <View className="border-t border-border-subtle">
                    <ListActionRow
                      label={t("Use Bot default model")}
                      onPress={() => setDraft({ ...draft, modelSelection: null })}
                    />
                  </View>
                ) : null}
              </ListSection>

              <View className="flex-row gap-2 pt-2">
                <View className="flex-1">
                  <Button label={t("Cancel")} fullWidth onPress={closeDraft} />
                </View>
                <View className="flex-1">
                  <Button
                    label={draft.editingId !== null ? t("Save") : t("Create schedule")}
                    tone="primary"
                    fullWidth
                    disabled={
                      saving || draft.title.trim().length === 0 || draft.prompt.trim().length === 0
                    }
                    loading={saving}
                    onPress={() => void handleSaveDraft()}
                  />
                </View>
              </View>
            </View>
          ) : (
            <>
              <Text className="px-1 text-xs leading-5 text-foreground-muted">
                {t(
                  "Runs automatically on Bot's schedule and lights up the Bot yellow dot when new updates arrive.",
                )}
              </Text>

              {loading ? (
                <Text className="py-6 text-center text-sm text-foreground-muted">
                  {t("Loading scheduled tasks…")}
                </Text>
              ) : tasks.length === 0 ? (
                <View className="gap-3">
                  <EmptyState
                    variant="plain"
                    title={t("Bot scheduled tasks")}
                    detail={t(
                      "No Bot scheduled tasks yet. Pick a starter template below or ask Bot directly in chat.",
                    )}
                  />
                  {canOperate && masterEnvironmentId !== null ? (
                    <ListSection>
                      <ListRow
                        icon="clock"
                        label={t("Daily board briefing")}
                        description={t(
                          "Weekdays 09:00 · Summarize blockers, completions, and priorities",
                        )}
                        onPress={() =>
                          openNewDraft({
                            title: t("Daily board briefing"),
                            prompt: t(
                              "Check the project board for blockers, overnight completions, and top priorities, then summarize in 5 bullet points.",
                            ),
                            scheduleMode: "fixed_time",
                            timeOfDay: "09:00",
                            weekdays: [1, 2, 3, 4, 5],
                          })
                        }
                      />
                      <View className="border-t border-border-subtle">
                        <ListRow
                          icon="fork.bot"
                          label={t("Stuck task patrol")}
                          description={t("Every 2 hours · Catch failed or stalled cross-host runs")}
                          onPress={() =>
                            openNewDraft({
                              title: t("Stuck task patrol"),
                              prompt: t(
                                "Inspect active cross-host tasks and threads. Flag anything stuck, failed, or waiting for review and list concise next steps.",
                              ),
                              scheduleMode: "interval",
                              intervalMinutes: "120",
                            })
                          }
                        />
                      </View>
                    </ListSection>
                  ) : null}
                </View>
              ) : (
                <View className="gap-2.5">
                  {tasks.map((task) => {
                    const status = reportedScheduledRunStatus(task);
                    const busy = busyTaskId === task.id;
                    return (
                      <View
                        key={task.id}
                        className="gap-2.5 rounded-2xl border border-border-subtle bg-grouped-card p-3.5"
                      >
                        <View className="flex-row items-center justify-between gap-3">
                          <View className="min-w-0 flex-1 flex-row items-center gap-2">
                            <View
                              className={cn(
                                "size-2 shrink-0 rounded-full",
                                STATUS_DOT_CLASS[status],
                              )}
                            />
                            <Text
                              className="min-w-0 flex-1 font-t3-medium text-sm text-foreground"
                              numberOfLines={1}
                            >
                              {task.title}
                            </Text>
                          </View>
                          {canOperate ? (
                            <ThemedSwitch
                              accessibilityLabel={task.title}
                              value={task.enabled}
                              disabled={busy}
                              onValueChange={(checked) => void handleToggleEnabled(task, checked)}
                            />
                          ) : null}
                        </View>

                        <Text className="text-xs text-foreground-muted">
                          {formatBotScheduleSummary(task, locale, messages)}
                          {task.enabled && task.nextRunAt
                            ? ` · ${t("Next run", undefined, "board")} ${formatNextScheduledTaskRun(task.nextRunAt, nowMs, messages)}`
                            : !task.enabled
                              ? ` · ${t("Paused")}`
                              : ""}
                        </Text>

                        {task.lastRunError ? (
                          <Text className="text-xs text-red-500" numberOfLines={2}>
                            {task.lastRunError}
                          </Text>
                        ) : null}

                        {canOperate ? (
                          <View className="flex-row flex-wrap gap-2 pt-0.5">
                            <Button
                              size="compact"
                              label={t("Run now")}
                              disabled={busy}
                              onPress={() => void handleRunNow(task)}
                            />
                            <Button
                              size="compact"
                              label={t("Edit")}
                              disabled={busy}
                              onPress={() => {
                                setTimePickerOpen(false);
                                setRunAtPicker(null);
                                setDraft(taskToDraft(task));
                              }}
                            />
                            <Button
                              size="compact"
                              tone="danger"
                              label={t("Delete")}
                              disabled={busy}
                              onPress={() => handleDelete(task)}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}
