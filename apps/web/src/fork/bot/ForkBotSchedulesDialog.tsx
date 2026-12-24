// fork: Bot-scoped scheduled tasks dialog powered by native ScheduledTaskService.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  reportedScheduledRunStatus,
  scheduledTaskThreadMode,
  type EnvironmentId,
  type ForkBotRecord,
  type ModelSelection,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertSchedule,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  Clock3Icon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { ScheduledRelativeLabel } from "../../components/settings/ScheduledRelativeLabel";
import {
  scheduleLabel,
  weekdayShortLabel,
} from "../../components/settings/scheduledTasksSettings.logic";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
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
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { readEnvironmentSettings, useClientSettings } from "../../hooks/useSettings";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { readEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { forkBoardCommands, refreshForkBotState, useBotScheduledTasks } from "../board/boardStore";
import { BotModelPicker } from "./BotModelPicker";

type BotScheduleMode = "fixed_time" | "interval" | "once";

const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

const STATUS_DOT_CLASS: Record<ReturnType<typeof reportedScheduledRunStatus>, string> = {
  never: "bg-muted-foreground/40",
  running: "bg-info",
  queued: "bg-warning",
  succeeded: "bg-success",
  failed: "bg-error",
};

function toDateTimeLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultOnceInputValue(): string {
  const next = new Date(Date.now() + 60 * 60 * 1000);
  next.setSeconds(0, 0);
  return toDateTimeLocalInput(next);
}

function toastFailure(
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  toastManager.add({
    type: "error",
    title: failure instanceof Error ? failure.message : String(failure),
  });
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
    runAt: defaultOnceInputValue(),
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
        ? toDateTimeLocalInput(parsedRunAt)
        : defaultOnceInputValue(),
    threadMode: scheduledTaskThreadMode(task),
    boundThreadId: task.threadId,
    modelSelection: task.modelSelection,
  };
}

export function ForkBotSchedulesDialog({
  open,
  bot,
  masterEnvironmentId,
  activeThreadId,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly bot: ForkBotRecord | null;
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly activeThreadId: ThreadId | null;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { tasks, timeZone, loading, canOperate } = useBotScheduledTasks(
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

  const [syncedOpen, setSyncedOpen] = useState(open);
  const [draft, setDraft] = useState<DraftSchedule | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  if (open !== syncedOpen) {
    setSyncedOpen(open);
    if (!open) {
      setDraft(null);
    }
  }

  const openNewDraft = (preset?: Partial<DraftSchedule>) => {
    setDraft({
      ...defaultDraft(activeThreadId),
      ...preset,
    });
  };

  const handleToggleEnabled = async (task: ScheduledTask, enabled: boolean) => {
    if (masterEnvironmentId === null || busyTaskId !== null || !canOperate) return;
    setBusyTaskId(task.id);
    const result = await setTaskEnabled({
      environmentId: masterEnvironmentId,
      input: { id: task.id, enabled },
    });
    setBusyTaskId(null);
    toastFailure(result);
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
      toastManager.add({ type: "success", title: t("Bot scheduled task triggered") });
    } else {
      toastFailure(result);
    }
  };

  const handleDelete = async (task: ScheduledTask) => {
    if (masterEnvironmentId === null || busyTaskId !== null || !canOperate) return;
    setBusyTaskId(task.id);
    const result = await deleteTask({
      environmentId: masterEnvironmentId,
      input: { id: task.id },
    });
    setBusyTaskId(null);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: t("Scheduled task deleted") });
    } else {
      toastFailure(result);
    }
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
    const uniqueDays = [...new Set(current.weekdays)].toSorted((a, b) => a - b);
    const allDays = uniqueDays.length === 0 || uniqueDays.length === 7;
    return {
      type: "fixed_time",
      timeOfDay: current.timeOfDay,
      ...(allDays ? {} : { weekdays: uniqueDays }),
    };
  };

  const handleSaveDraft = async () => {
    if (draft === null || masterEnvironmentId === null || !canOperate || saving) return;
    const title = draft.title.trim();
    const prompt = draft.prompt.trim();
    const schedule = buildSchedule(draft);
    const modelSelection =
      draft.modelSelection ??
      resolveBotDefaultModel(
        readEnvironmentProviders(masterEnvironmentId) ?? [],
        bot?.modelSelection ?? null,
        readEnvironmentSettings(masterEnvironmentId).defaultModelSelection,
      );
    if (!title || !prompt || schedule === null || modelSelection === null) {
      toastManager.add({ type: "warning", title: t("Please complete schedule settings") });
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
        toastFailure(ensured);
        return;
      }
      projectId = ensured.value.bot.projectId;
      refreshForkBotState(masterEnvironmentId);
    }
    if (projectId === null) {
      setSaving(false);
      toastManager.add({ type: "error", title: t("Bot workspace is not ready yet") });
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
      toastManager.add({
        type: "success",
        title: draft.editingId !== null ? t("Saved") : t("Scheduled task created"),
      });
      setDraft(null);
    } else {
      toastFailure(result);
    }
  };

  const toggleWeekday = (day: number) => {
    if (draft === null) return;
    const exists = draft.weekdays.includes(day);
    const next = exists ? draft.weekdays.filter((item) => item !== day) : [...draft.weekdays, day];
    setDraft({ ...draft, weekdays: next.length === 0 ? [day] : next });
  };

  const scheduleModeLabel =
    draft?.scheduleMode === "interval"
      ? t("Interval")
      : draft?.scheduleMode === "once"
        ? t("One-time")
        : t("Daily or weekly");

  const threadModeLabel =
    draft?.threadMode === "continue"
      ? t("Continue current topic")
      : draft?.threadMode === "fresh_session"
        ? t("Same topic, fresh context")
        : t("New topic each run");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <div className="flex items-center gap-2">
              {draft !== null ? (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t("Back")}
                  onClick={() => setDraft(null)}
                >
                  <ArrowLeftIcon className="size-3.5" />
                </Button>
              ) : (
                <CalendarClockIcon className="size-4 text-muted-foreground" />
              )}
              <DialogTitle>
                {draft !== null
                  ? draft.editingId !== null
                    ? t("Edit scheduled task")
                    : t("New Bot schedule")
                  : t("Bot scheduled tasks")}
              </DialogTitle>
            </div>
            {draft === null && canOperate ? (
              <Button size="xs" onClick={() => openNewDraft()}>
                <PlusIcon className="size-3.5" />
                {t("New schedule")}
              </Button>
            ) : null}
          </div>
          <DialogDescription>
            {t(
              "Runs automatically on Bot's schedule and lights up the Bot yellow dot when new updates arrive.",
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {draft !== null ? (
            <div className="flex flex-col gap-3.5">
              <div className="flex flex-col gap-1">
                <label className="text-2xs font-medium text-muted-foreground">{t("Title")}</label>
                <Input
                  value={draft.title}
                  placeholder={t("Daily board briefing")}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-2xs font-medium text-muted-foreground">
                  {t("Prompt for Bot")}
                </label>
                <Textarea
                  rows={4}
                  value={draft.prompt}
                  placeholder={t(
                    "Check the project board for blockers, overnight completions, and top priorities, then summarize in 5 bullet points.",
                  )}
                  onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">{t("Frequency")}</span>
                  <Select
                    value={draft.scheduleMode}
                    onValueChange={(value) => {
                      if (value === "fixed_time" || value === "interval" || value === "once") {
                        setDraft({ ...draft, scheduleMode: value });
                      }
                    }}
                  >
                    <SelectTrigger size="compact">
                      <SelectValue>{scheduleModeLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="fixed_time">{t("Daily or weekly")}</SelectItem>
                      <SelectItem value="interval">{t("Interval")}</SelectItem>
                      <SelectItem value="once">{t("One-time")}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>

                {draft.scheduleMode === "fixed_time" ? (
                  <div className="flex flex-col gap-1">
                    <label className="text-2xs text-muted-foreground">{t("Time of day")}</label>
                    <Input
                      type="time"
                      value={draft.timeOfDay}
                      onChange={(event) => setDraft({ ...draft, timeOfDay: event.target.value })}
                    />
                  </div>
                ) : draft.scheduleMode === "interval" ? (
                  <div className="flex flex-col gap-1">
                    <label className="text-2xs text-muted-foreground">{t("Every (minutes)")}</label>
                    <Input
                      type="number"
                      min={1}
                      value={draft.intervalMinutes}
                      onChange={(event) =>
                        setDraft({ ...draft, intervalMinutes: event.target.value })
                      }
                    />
                  </div>
                ) : (
                  <div className="flex flex-col gap-1">
                    <label className="text-2xs text-muted-foreground">{t("Run at")}</label>
                    <Input
                      type="datetime-local"
                      value={draft.runAt}
                      onChange={(event) => setDraft({ ...draft, runAt: event.target.value })}
                    />
                  </div>
                )}
              </div>

              {draft.scheduleMode === "fixed_time" ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {ALL_WEEKDAYS.map((day) => {
                    const active = draft.weekdays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleWeekday(day)}
                        className={cn(
                          "rounded-md border px-2 py-1 text-2xs font-medium transition-colors",
                          active
                            ? "border-foreground/30 bg-accent text-accent-foreground"
                            : "border-border/70 text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {weekdayShortLabel(day, locale)}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">{t("Topic delivery")}</span>
                  <Select
                    value={draft.threadMode}
                    onValueChange={(value) => {
                      if (
                        value === "new_thread" ||
                        value === "continue" ||
                        value === "fresh_session"
                      ) {
                        setDraft({ ...draft, threadMode: value });
                      }
                    }}
                  >
                    <SelectTrigger size="compact">
                      <SelectValue>{threadModeLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="new_thread">{t("New topic each run")}</SelectItem>
                      <SelectItem value="continue">{t("Continue current topic")}</SelectItem>
                      <SelectItem value="fresh_session">
                        {t("Same topic, fresh context")}
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">{t("Model")}</span>
                  {masterEnvironmentId !== null ? (
                    <BotModelPicker
                      environmentId={masterEnvironmentId}
                      botModel={bot?.modelSelection ?? null}
                      value={draft.modelSelection}
                      onChange={(modelSelection) => setDraft({ ...draft, modelSelection })}
                      disabled={saving || !canOperate}
                    />
                  ) : null}
                </div>
              </div>
            </div>
          ) : loading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("Loading scheduled tasks…")}
            </p>
          ) : tasks.length === 0 ? (
            <div className="flex flex-col gap-3">
              <p className="text-xs text-muted-foreground">
                {t(
                  "No Bot scheduled tasks yet. Pick a starter template below or ask Bot directly in chat.",
                )}
              </p>
              {canOperate ? (
                <div className="grid gap-2">
                  <button
                    type="button"
                    onClick={() =>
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
                    className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-card/50 p-3 text-left transition-colors hover:border-border hover:bg-card"
                  >
                    <Clock3Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-xs font-medium text-foreground">
                        {t("Daily board briefing")}
                      </span>
                      <span className="text-2xs text-muted-foreground">
                        {t("Weekdays 09:00 · Summarize blockers, completions, and priorities")}
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      openNewDraft({
                        title: t("Stuck task patrol"),
                        prompt: t(
                          "Inspect active cross-host tasks and threads. Flag anything stuck, failed, or waiting for review and list concise next steps.",
                        ),
                        scheduleMode: "interval",
                        intervalMinutes: "120",
                      })
                    }
                    className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-card/50 p-3 text-left transition-colors hover:border-border hover:bg-card"
                  >
                    <CalendarClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-xs font-medium text-foreground">
                        {t("Stuck task patrol")}
                      </span>
                      <span className="text-2xs text-muted-foreground">
                        {t("Every 2 hours · Catch failed or stalled cross-host runs")}
                      </span>
                    </div>
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {tasks.map((task) => {
                const status = reportedScheduledRunStatus(task);
                const busy = busyTaskId === task.id;
                return (
                  <div
                    key={task.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn("size-2 shrink-0 rounded-full", STATUS_DOT_CLASS[status])}
                          aria-hidden
                        />
                        <span className="truncate text-xs font-medium text-foreground">
                          {task.title}
                        </span>
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        {scheduleLabel(
                          task.schedule,
                          timestampFormat,
                          timeZone,
                          task.nextRunAt,
                          messages,
                          locale,
                        )}
                        {task.enabled && task.nextRunAt ? (
                          <>
                            {" · "}
                            {t("Next run", undefined, "board")}{" "}
                            <ScheduledRelativeLabel value={task.nextRunAt} />
                          </>
                        ) : !task.enabled ? (
                          <>
                            {" · "}
                            {t("Paused")}
                          </>
                        ) : null}
                      </p>
                      {task.lastRunError ? (
                        <p className="truncate text-2xs text-error">{task.lastRunError}</p>
                      ) : null}
                    </div>

                    {canOperate ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Switch
                          aria-label={task.title}
                          checked={task.enabled}
                          disabled={busy}
                          onCheckedChange={(checked) => void handleToggleEnabled(task, checked)}
                        />
                        <SharedTooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t("Run now")}
                              disabled={busy}
                              onClick={() => void handleRunNow(task)}
                            />
                          }
                          label={t("Run now")}
                        >
                          <PlayIcon className="size-3.5" />
                        </SharedTooltipTrigger>
                        <SharedTooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t("Edit")}
                              disabled={busy}
                              onClick={() => setDraft(taskToDraft(task))}
                            />
                          }
                          label={t("Edit")}
                        >
                          <PencilIcon className="size-3.5" />
                        </SharedTooltipTrigger>
                        <SharedTooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={t("Delete")}
                              disabled={busy}
                              onClick={() => void handleDelete(task)}
                            />
                          }
                          label={t("Delete")}
                        >
                          <Trash2Icon className="size-3.5 text-muted-foreground" />
                        </SharedTooltipTrigger>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </DialogPanel>

        <DialogFooter>
          {draft !== null ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                {t("Cancel")}
              </Button>
              <Button
                size="sm"
                disabled={
                  saving || draft.title.trim().length === 0 || draft.prompt.trim().length === 0
                }
                onClick={() => void handleSaveDraft()}
              >
                {draft.editingId !== null ? t("Save changes") : t("Create schedule")}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("Close")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
