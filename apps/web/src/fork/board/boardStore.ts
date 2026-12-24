// fork: client state, RPC subscriptions, commands, and board projection hook.
import { useAtomValue } from "@effect/atom-react";
import {
  BOARD_UNGROUPED_THREAD_GROUP_ID,
  boardProjectMemberKey,
  countBoardNeedsYou,
  deriveBotAttentionStatus,
  projectBoard,
  shortenEnvironmentLabel,
  type BoardDoneWindow,
  type BoardEnvironmentInfo,
  type BoardProjectInfo,
  type BoardProjectionResult,
  type BotAttentionStatus,
} from "@t3tools/client-runtime/fork/board/boardProjection";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  FORK_BOARD_WS_METHODS,
  FORK_BOT_PROJECT_ID_PREFIX,
  isForkBotProjectId,
  ORCHESTRATION_V2_WS_METHODS,
  type EnvironmentId,
  type ForkBoardActiveStage,
  type ForkBoardIntakeSettings,
  type ForkBoardSnapshot,
  type ForkBotRecord,
  type ForkBotState,
  type ProjectId,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAllQuietThreadShells, useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useUiStateStore } from "../../uiStateStore";
import type { BoardProjectVisual } from "./BoardProjectBadge";

const forkBoardSnapshotAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-board:subscribe",
  tag: FORK_BOARD_WS_METHODS.boardSubscribe,
  idleTtlMs: 60_000,
});

const forkBotStateAtom = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-bot:state",
  tag: FORK_BOARD_WS_METHODS.botGetState,
  staleTimeMs: 5_000,
  idleTtlMs: 60_000,
});

const serial = {
  mode: "serial" as const,
  key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
};

export const forkBoardCommands = {
  updateBotProfile: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-bot:update-profile",
    tag: FORK_BOARD_WS_METHODS.botUpdateProfile,
    concurrency: serial,
  }),
  newBotTopic: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-bot:new-topic",
    tag: FORK_BOARD_WS_METHODS.botNewTopic,
    concurrency: serial,
  }),
  createTask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:create-task",
    tag: FORK_BOARD_WS_METHODS.boardCreateTask,
    concurrency: serial,
  }),
  batchCreateTasks: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:batch-create-tasks",
    tag: FORK_BOARD_WS_METHODS.boardBatchCreateTasks,
    concurrency: serial,
  }),
  quickCapture: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:quick-capture",
    tag: FORK_BOARD_WS_METHODS.boardQuickCapture,
    concurrency: serial,
  }),
  retryEnrichment: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:retry-enrichment",
    tag: FORK_BOARD_WS_METHODS.boardRetryEnrichment,
    concurrency: serial,
  }),
  extractFromThread: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:extract-from-thread",
    tag: FORK_BOARD_WS_METHODS.boardExtractFromThread,
    concurrency: serial,
  }),
  updateIntakeSettings: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:update-intake-settings",
    tag: FORK_BOARD_WS_METHODS.boardUpdateIntakeSettings,
    concurrency: serial,
  }),
  updateTask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:update-task",
    tag: FORK_BOARD_WS_METHODS.boardUpdateTask,
    concurrency: serial,
  }),
  moveStage: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:move-stage",
    tag: FORK_BOARD_WS_METHODS.boardMoveStage,
    concurrency: serial,
  }),
  archiveTask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:archive-task",
    tag: FORK_BOARD_WS_METHODS.boardArchiveTask,
    concurrency: serial,
  }),
  restoreTask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:restore-task",
    tag: FORK_BOARD_WS_METHODS.boardRestoreTask,
    concurrency: serial,
  }),
  deleteTask: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:delete-task",
    tag: FORK_BOARD_WS_METHODS.boardDeleteTask,
    concurrency: serial,
  }),
  linkThread: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:link-thread",
    tag: FORK_BOARD_WS_METHODS.boardLinkThread,
    concurrency: serial,
  }),
  unlinkThread: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:unlink-thread",
    tag: FORK_BOARD_WS_METHODS.boardUnlinkThread,
    concurrency: serial,
  }),
  promoteThread: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:promote-thread",
    tag: FORK_BOARD_WS_METHODS.boardPromoteThread,
    concurrency: serial,
  }),
  setManualNeedsYou: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:set-manual-needs-you",
    tag: FORK_BOARD_WS_METHODS.boardSetManualNeedsYou,
    concurrency: serial,
  }),
  launchThread: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-board:launch-thread",
    tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
    concurrency: serial,
  }),
};

export function refreshForkBotState(environmentId: EnvironmentId): void {
  appAtomRegistry.refresh(forkBotStateAtom({ environmentId, input: {} }));
}

const EMPTY_BOARD_SNAPSHOT_ATOM = Atom.make<AsyncResult.AsyncResult<ForkBoardSnapshot, unknown>>(
  AsyncResult.initial(false),
).pipe(Atom.withLabel("fork-board:snapshot:empty"));

const EMPTY_BOT_STATE_ATOM = Atom.make<AsyncResult.AsyncResult<ForkBotState, unknown>>(
  AsyncResult.initial(false),
).pipe(Atom.withLabel("fork-bot:state:empty"));

const anyEnvironmentThreadGroupsEnabledAtom = Atom.make((get) => {
  for (const config of get(environmentServerConfigsAtom).values()) {
    if (config?.settings.threadGroupsEnabled === true) return true;
  }
  return false;
}).pipe(Atom.withLabel("fork-board:any-thread-groups-enabled"));

export type BoardLayoutMode = "flat" | "grouped";

interface BoardUiStoreState {
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly projectKey: string | null;
  readonly filterEnvironmentId: EnvironmentId | null;
  readonly threadGroupId: string | null;
  readonly layout: BoardLayoutMode;
  readonly includeOrdinaryThreads: boolean;
  readonly doneWindow: BoardDoneWindow;
  readonly searchQuery: string;
  readonly createDialogOpen: boolean;
  readonly createDialogStage: ForkBoardActiveStage;
  readonly archiveSheetOpen: boolean;
  readonly botDockOpen: boolean;
  readonly botSelectedTopicId: ThreadId | null;
  readonly botDraftMode: boolean;
  readonly botSidebarOpen: boolean;
  readonly setMasterEnvironmentId: (environmentId: EnvironmentId | null) => void;
  readonly setProjectKey: (projectKey: string | null) => void;
  readonly setFilterEnvironmentId: (environmentId: EnvironmentId | null) => void;
  readonly setThreadGroupId: (threadGroupId: string | null) => void;
  readonly setLayout: (layout: BoardLayoutMode) => void;
  readonly setIncludeOrdinaryThreads: (include: boolean) => void;
  readonly setDoneWindow: (doneWindow: BoardDoneWindow) => void;
  readonly setSearchQuery: (query: string) => void;
  readonly openCreateDialog: (stage?: ForkBoardActiveStage) => void;
  readonly closeCreateDialog: () => void;
  readonly setArchiveSheetOpen: (open: boolean) => void;
  readonly setBotDockOpen: (open: boolean) => void;
  readonly setBotSelectedTopicId: (threadId: ThreadId | null) => void;
  readonly setBotDraftMode: (draftMode: boolean) => void;
  readonly setBotSidebarOpen: (open: boolean) => void;
}

function normalizePersistedIncludeOrdinary(persisted: unknown): boolean {
  if (typeof persisted !== "object" || persisted === null) return true;
  const record = persisted as {
    readonly includeOrdinaryThreads?: unknown;
    readonly ordinaryThreadMode?: unknown;
  };
  if (typeof record.includeOrdinaryThreads === "boolean") {
    return record.includeOrdinaryThreads;
  }
  if (record.ordinaryThreadMode === "off") return false;
  return true;
}

function normalizePersistedDoneWindow(persisted: unknown): BoardDoneWindow {
  if (typeof persisted !== "object" || persisted === null) return "24h";
  const record = persisted as { readonly doneWindow?: unknown };
  if (
    record.doneWindow === "6h" ||
    record.doneWindow === "24h" ||
    record.doneWindow === "3d" ||
    record.doneWindow === "7d"
  ) {
    return record.doneWindow;
  }
  return "24h";
}

export const useBoardUiStore = create<BoardUiStoreState>()(
  persist(
    (set) => ({
      masterEnvironmentId: null,
      projectKey: null,
      filterEnvironmentId: null,
      threadGroupId: null,
      layout: "flat",
      includeOrdinaryThreads: true,
      doneWindow: "24h",
      searchQuery: "",
      createDialogOpen: false,
      createDialogStage: "todo",
      archiveSheetOpen: false,
      botDockOpen: false,
      botSelectedTopicId: null,
      botDraftMode: false,
      botSidebarOpen: true,
      setMasterEnvironmentId: (masterEnvironmentId) =>
        set({ masterEnvironmentId, botSelectedTopicId: null, botDraftMode: false }),
      setProjectKey: (projectKey) => set({ projectKey }),
      setFilterEnvironmentId: (filterEnvironmentId) => set({ filterEnvironmentId }),
      setThreadGroupId: (threadGroupId) => set({ threadGroupId }),
      setLayout: (layout) => set({ layout }),
      setIncludeOrdinaryThreads: (includeOrdinaryThreads) => set({ includeOrdinaryThreads }),
      setDoneWindow: (doneWindow) => set({ doneWindow }),
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      openCreateDialog: (stage = "todo") =>
        set({ createDialogOpen: true, createDialogStage: stage }),
      closeCreateDialog: () => set({ createDialogOpen: false }),
      setArchiveSheetOpen: (archiveSheetOpen) => set({ archiveSheetOpen }),
      setBotDockOpen: (botDockOpen) => set({ botDockOpen }),
      setBotSelectedTopicId: (botSelectedTopicId) =>
        set((state) => ({
          botSelectedTopicId,
          botDraftMode: botSelectedTopicId !== null ? false : state.botDraftMode,
        })),
      setBotDraftMode: (botDraftMode) => set({ botDraftMode }),
      setBotSidebarOpen: (botSidebarOpen) => set({ botSidebarOpen }),
    }),
    {
      name: "t3x:fork-board-ui-v1",
      partialize: (state) => ({
        masterEnvironmentId: state.masterEnvironmentId,
        layout: state.layout,
        includeOrdinaryThreads: state.includeOrdinaryThreads,
        doneWindow: state.doneWindow,
        botSidebarOpen: state.botSidebarOpen,
      }),
      merge: (persistedState, currentState) => {
        const persisted =
          typeof persistedState === "object" && persistedState !== null
            ? (persistedState as Partial<BoardUiStoreState>)
            : {};
        return {
          ...currentState,
          ...persisted,
          includeOrdinaryThreads: normalizePersistedIncludeOrdinary(persistedState),
          doneWindow: normalizePersistedDoneWindow(persistedState),
        };
      },
    },
  ),
);

function collectExcludedBotProjects(input: {
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly bots: ReadonlyArray<ForkBotRecord>;
  readonly rawProjects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
  }>;
}): ReadonlySet<string> {
  const excluded = new Set<string>();
  if (input.masterEnvironmentId !== null) {
    for (const bot of input.bots) {
      if (bot.projectId !== null) {
        excluded.add(boardProjectMemberKey(input.masterEnvironmentId, bot.projectId));
      }
    }
  }
  for (const project of input.rawProjects) {
    if (isForkBotProjectId(project.id)) {
      excluded.add(boardProjectMemberKey(project.environmentId, project.id));
    }
  }
  return excluded;
}

export function useMasterBoardEnvironmentId(): EnvironmentId | null {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const preferred = useBoardUiStore((state) => state.masterEnvironmentId);

  if (preferred !== null && environments.some((env) => env.environmentId === preferred)) {
    return preferred;
  }
  if (primaryEnvironmentId !== null) return primaryEnvironmentId;
  return environments[0]?.environmentId ?? null;
}

export function useBoardEnvironments(): ReadonlyArray<BoardEnvironmentInfo> {
  const { environments: rawEnvironments } = useEnvironments();
  return rawEnvironments.map((env) => ({
    environmentId: env.environmentId,
    label: env.label,
    shortLabel: shortenEnvironmentLabel(env.label) || env.label,
    connected: env.connection.phase === "connected",
  }));
}

export function useCanOperateBoard(): boolean {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  return useEnvironmentScope(masterEnvironmentId, AuthOrchestrationOperateScope);
}

function useForkBoardSnapshot(environmentId: EnvironmentId | null) {
  const result = useAtomValue(
    environmentId === null
      ? EMPTY_BOARD_SNAPSHOT_ATOM
      : forkBoardSnapshotAtom({ environmentId, input: {} }),
  );
  const snapshot = AsyncResult.value(result).pipe(Option.getOrNull);
  const loading = AsyncResult.isWaiting(result) && snapshot === null;
  return { snapshot, loading };
}

/** Unfiltered, streaming-quiet Needs Review badge counter for global sidebar and BotPage. */
export function useBoardNeedsYouCount(): number {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { snapshot } = useForkBoardSnapshot(masterEnvironmentId);
  const rawProjects = useProjects();
  const threads = useQuietThreadShells();
  const includeOrdinaryThreads = useBoardUiStore((state) => state.includeOrdinaryThreads);
  const localLastVisitedAtByKey = useUiStateStore((state) => state.threadLastVisitedAtById);

  const excludedBotProjects = collectExcludedBotProjects({
    masterEnvironmentId,
    bots: snapshot?.bots ?? [],
    rawProjects,
  });

  return countBoardNeedsYou({
    tasks: snapshot?.tasks ?? [],
    threads,
    excludedBotProjects,
    localLastVisitedAtByKey,
    includeOrdinaryThreads,
  });
}

export function useForkBotState(environmentId: EnvironmentId | null) {
  const result = useAtomValue(
    environmentId === null ? EMPTY_BOT_STATE_ATOM : forkBotStateAtom({ environmentId, input: {} }),
  );
  const state = AsyncResult.value(result).pipe(Option.getOrNull);
  const loading = AsyncResult.isWaiting(result) && state === null;
  return { state, loading };
}

/** Streaming-quiet Bot attention & running indicator for sidebar and topic picker. */
export function useBotAttentionStatus(): BotAttentionStatus {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { state: botState } = useForkBotState(masterEnvironmentId);
  const threads = useAllQuietThreadShells();
  const localLastVisitedAtByKey = useUiStateStore((state) => state.threadLastVisitedAtById);

  return deriveBotAttentionStatus({
    masterEnvironmentId,
    botProjectId: botState?.bot.projectId ?? null,
    threads,
    localLastVisitedAtByKey,
  });
}

const EMPTY_FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("fork-bot:permission:empty"));

export function useBotScheduledTasks(
  environmentId: EnvironmentId | null,
  botProjectId: ProjectId | null,
): {
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly enabledCount: number;
  readonly timeZone: string | undefined;
  readonly loading: boolean;
  readonly canOperate: boolean;
} {
  const query = useEnvironmentQuery(
    environmentId !== null
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const canOperate = useAtomValue(
    environmentId !== null
      ? serverEnvironment.upsertScheduledTask.permissionAtom(environmentId)
      : EMPTY_FALSE_ATOM,
  );
  const tasks = (query.data?.tasks ?? []).filter(
    (task) =>
      (botProjectId !== null && task.projectId === botProjectId) ||
      task.projectId.startsWith(FORK_BOT_PROJECT_ID_PREFIX),
  );
  const enabledCount = tasks.filter((task) => task.enabled).length;
  return {
    tasks,
    enabledCount,
    timeZone: query.data?.timeZone,
    loading: query.isPending && query.data === null,
    canOperate,
  };
}

export interface ProjectedBoardContext {
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly snapshot: ForkBoardSnapshot | null;
  readonly loading: boolean;
  readonly bots: ReadonlyArray<ForkBotRecord>;
  readonly intakeSettings: ForkBoardIntakeSettings;
  readonly environments: ReadonlyArray<BoardEnvironmentInfo>;
  readonly projects: ReadonlyArray<BoardProjectInfo>;
  readonly projectVisualsByKey: ReadonlyMap<string, BoardProjectVisual>;
  readonly projection: BoardProjectionResult;
  readonly threadGroupsEnabled: boolean;
  readonly effectiveThreadGroupId: string | null;
  readonly canOperate: boolean;
}

export function useProjectedBoard(): ProjectedBoardContext {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { snapshot, loading } = useForkBoardSnapshot(masterEnvironmentId);
  const environments = useBoardEnvironments();
  const rawProjects = useProjects();
  // Quiet thread shells avoid streaming-tick re-renders while still reacting immediately to phase,
  // approval, completion, and visit state transitions.
  const threads = useQuietThreadShells();
  const nowMinute = useNowMinute();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const threadGroupsEnabled = useAtomValue(anyEnvironmentThreadGroupsEnabledAtom);
  const canOperate = useEnvironmentScope(masterEnvironmentId, AuthOrchestrationOperateScope);
  const localLastVisitedAtByKey = useUiStateStore((state) => state.threadLastVisitedAtById);

  const projectKey = useBoardUiStore((state) => state.projectKey);
  const filterEnvironmentId = useBoardUiStore((state) => state.filterEnvironmentId);
  const rawThreadGroupId = useBoardUiStore((state) => state.threadGroupId);
  const includeOrdinaryThreads = useBoardUiStore((state) => state.includeOrdinaryThreads);
  const doneWindow = useBoardUiStore((state) => state.doneWindow);
  const searchQuery = useBoardUiStore((state) => state.searchQuery);

  const hasAnyThreadGroups = threads.some(
    (thread) => thread.deletedAt === null && thread.group != null,
  );
  const effectiveThreadGroupId =
    rawThreadGroupId === null
      ? null
      : rawThreadGroupId === BOARD_UNGROUPED_THREAD_GROUP_ID
        ? threadGroupsEnabled || hasAnyThreadGroups
          ? BOARD_UNGROUPED_THREAD_GROUP_ID
          : null
        : threads.some(
              (thread) => thread.deletedAt === null && thread.group?.id === rawThreadGroupId,
            )
          ? rawThreadGroupId
          : null;

  const bots = snapshot?.bots ?? [];
  const intakeSettings: ForkBoardIntakeSettings = snapshot?.intakeSettings ?? {
    helperModelSelection: null,
  };
  const excludedBotProjects = collectExcludedBotProjects({
    masterEnvironmentId,
    bots,
    rawProjects,
  });

  const projectsByKey = new Map<
    string,
    {
      label: string;
      memberKeys: Set<string>;
      projectIds: Set<string>;
      samples: Array<(typeof rawProjects)[number]>;
    }
  >();
  for (const project of rawProjects) {
    if (excludedBotProjects.has(boardProjectMemberKey(project.environmentId, project.id))) {
      continue;
    }
    const key = deriveLogicalProjectKeyFromSettings(project, groupingSettings);
    const existing = projectsByKey.get(key);
    if (existing) {
      existing.memberKeys.add(boardProjectMemberKey(project.environmentId, project.id));
      existing.projectIds.add(project.id);
      existing.samples.push(project);
    } else {
      projectsByKey.set(key, {
        label: project.title,
        memberKeys: new Set([boardProjectMemberKey(project.environmentId, project.id)]),
        projectIds: new Set([project.id]),
        samples: [project],
      });
    }
  }
  const projects: Array<BoardProjectInfo> = [];
  const projectVisualsByKey = new Map<string, BoardProjectVisual>();
  for (const [key, value] of projectsByKey.entries()) {
    projects.push({
      projectKey: key,
      label: value.label,
      memberKeys: value.memberKeys,
      projectIds: value.projectIds,
    });
    const sortedSamples = value.samples.toSorted((left, right) => {
      const leftPreferred = left.environmentId === masterEnvironmentId ? 1 : 0;
      const rightPreferred = right.environmentId === masterEnvironmentId ? 1 : 0;
      return rightPreferred - leftPreferred;
    });
    const [primary, ...fallbacks] = sortedSamples;
    if (primary) {
      projectVisualsByKey.set(key, { primary, fallbacks });
    }
  }

  const parsedNowMs = Date.parse(`${nowMinute}:00Z`);
  const baseProjectionInput = {
    tasks: snapshot?.tasks ?? [],
    enrichmentStatuses: snapshot?.enrichmentStatuses,
    threads,
    environments,
    projects,
    excludedBotProjects,
    localLastVisitedAtByKey,
    nowMs: Number.isFinite(parsedNowMs) ? parsedNowMs : undefined,
  };
  const initialProjection = projectBoard({
    ...baseProjectionInput,
    filters: {
      projectKey,
      environmentId: filterEnvironmentId,
      threadGroupId: effectiveThreadGroupId,
      includeOrdinaryThreads,
      doneWindow,
      query: searchQuery,
    },
  });
  const resolvedThreadGroupId =
    effectiveThreadGroupId !== null &&
    effectiveThreadGroupId !== BOARD_UNGROUPED_THREAD_GROUP_ID &&
    !initialProjection.threadGroupOptions.some((option) => option.id === effectiveThreadGroupId)
      ? null
      : effectiveThreadGroupId;
  const projection =
    resolvedThreadGroupId === effectiveThreadGroupId
      ? initialProjection
      : projectBoard({
          ...baseProjectionInput,
          filters: {
            projectKey,
            environmentId: filterEnvironmentId,
            threadGroupId: resolvedThreadGroupId,
            includeOrdinaryThreads,
            doneWindow,
            query: searchQuery,
          },
        });

  return {
    masterEnvironmentId,
    snapshot,
    loading,
    bots,
    intakeSettings,
    environments,
    projects,
    projectVisualsByKey,
    projection,
    threadGroupsEnabled,
    effectiveThreadGroupId: resolvedThreadGroupId,
    canOperate,
  };
}
