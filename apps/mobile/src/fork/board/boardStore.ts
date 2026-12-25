// fork: mobile state, RPC subscriptions, commands, and board projection hooks.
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
  type BoardLaneId,
  type BoardProjectInfo,
  type BoardProjectionResult,
  type BotAttentionStatus,
} from "@t3tools/client-runtime/fork/board/boardProjection";
import { createForkBoardRpc } from "@t3tools/client-runtime/fork/board/forkBoardRpc";
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  AuthOrchestrationOperateScope,
  FORK_BOT_PROJECT_ID_PREFIX,
  isForkBotProjectId,
  type EnvironmentId,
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

import { connectionAtomRuntime } from "../../connection/runtime";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const {
  boardSnapshotAtom: forkBoardSnapshotAtom,
  botStateAtom: forkBotStateAtom,
  commands: forkBoardCommands,
} = createForkBoardRpc(connectionAtomRuntime);

export { forkBoardCommands };

export function refreshForkBotState(environmentId: EnvironmentId): void {
  appAtomRegistry.refresh(forkBotStateAtom({ environmentId, input: {} }));
}

export function refreshForkBoardSnapshot(environmentId: EnvironmentId): void {
  appAtomRegistry.refresh(forkBoardSnapshotAtom({ environmentId, input: {} }));
}

const EMPTY_BOARD_SNAPSHOT_ATOM = Atom.make<AsyncResult.AsyncResult<ForkBoardSnapshot, unknown>>(
  AsyncResult.initial(false),
).pipe(Atom.withLabel("mobile-fork-board:snapshot:empty"));

const EMPTY_BOT_STATE_ATOM = Atom.make<AsyncResult.AsyncResult<ForkBotState, unknown>>(
  AsyncResult.initial(false),
).pipe(Atom.withLabel("mobile-fork-bot:state:empty"));

const EMPTY_FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("mobile-fork-bot:permission:empty"));

const anyEnvironmentThreadGroupsEnabledAtom = Atom.make((get) => {
  for (const config of get(environmentServerConfigsAtom).values()) {
    if (config?.settings.threadGroupsEnabled === true) return true;
  }
  return false;
}).pipe(Atom.withLabel("mobile-fork-board:any-thread-groups-enabled"));

export interface MobileBoardFilters {
  readonly projectKey: string | null;
  readonly filterEnvironmentId: EnvironmentId | null;
  readonly threadGroupId: string | null;
  readonly query: string;
}

export const mobileBoardFiltersAtom = Atom.make<MobileBoardFilters>({
  projectKey: null,
  filterEnvironmentId: null,
  threadGroupId: null,
  query: "",
}).pipe(Atom.keepAlive, Atom.withLabel("mobile-fork-board:filters"));

export const mobileBotSelectedTopicAtom = Atom.make<ThreadId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-fork-bot:selected-topic"),
);

export const mobileBotDraftModeAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-fork-bot:draft-mode"),
);

export function setMobileBoardFilters(
  updater: Partial<MobileBoardFilters> | ((current: MobileBoardFilters) => MobileBoardFilters),
): void {
  appAtomRegistry.update(mobileBoardFiltersAtom, (current) =>
    typeof updater === "function" ? updater(current) : { ...current, ...updater },
  );
}

export function setMobileBotSelectedTopic(threadId: ThreadId | null): void {
  appAtomRegistry.set(mobileBotSelectedTopicAtom, threadId);
  if (threadId !== null) {
    appAtomRegistry.set(mobileBotDraftModeAtom, false);
  }
}

export function setMobileBotDraftMode(draftMode: boolean): void {
  appAtomRegistry.set(mobileBotDraftModeAtom, draftMode);
}

export function useBoardPreferences() {
  const prefResult = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const prefs = AsyncResult.isSuccess(prefResult) ? prefResult.value : undefined;
  return {
    masterEnvironmentId: prefs?.forkBoardMasterEnvironmentId ?? null,
    includeOrdinaryThreads: prefs?.forkBoardIncludeOrdinary ?? true,
    doneWindow: (prefs?.forkBoardDoneWindow ?? "24h") as BoardDoneWindow,
    activeLane: (prefs?.forkBoardActiveLane ?? "doing") as BoardLaneId,
    setMasterEnvironmentId: (environmentId: EnvironmentId | null) => {
      appAtomRegistry.set(mobileBotSelectedTopicAtom, null);
      appAtomRegistry.set(mobileBotDraftModeAtom, false);
      void save({ forkBoardMasterEnvironmentId: environmentId });
    },
    setIncludeOrdinaryThreads: (include: boolean) =>
      void save({ forkBoardIncludeOrdinary: include }),
    setDoneWindow: (doneWindow: BoardDoneWindow) => void save({ forkBoardDoneWindow: doneWindow }),
    setActiveLane: (lane: BoardLaneId) => void save({ forkBoardActiveLane: lane }),
  };
}

export function useMasterBoardEnvironmentId(): EnvironmentId | null {
  const { environments } = useEnvironments();
  const { masterEnvironmentId: preferred } = useBoardPreferences();
  if (preferred !== null && environments.some((env) => env.environmentId === preferred)) {
    return preferred;
  }
  const connected =
    environments.find((env) => env.pinned && env.connection.phase === "connected") ??
    environments.find((env) => env.connection.phase === "connected") ??
    environments[0];
  return connected?.environmentId ?? null;
}

export function useBoardEnvironments(): ReadonlyArray<BoardEnvironmentInfo> {
  const { environments } = useEnvironments();
  return environments.map((env) => ({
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

export function useForkBoardSnapshot(environmentId: EnvironmentId | null) {
  const result = useAtomValue(
    environmentId === null
      ? EMPTY_BOARD_SNAPSHOT_ATOM
      : forkBoardSnapshotAtom({ environmentId, input: {} }),
  );
  const snapshot = AsyncResult.value(result).pipe(Option.getOrNull);
  const loading = AsyncResult.isWaiting(result) && snapshot === null;
  return { snapshot, loading };
}

export function useForkBotState(environmentId: EnvironmentId | null) {
  const result = useAtomValue(
    environmentId === null ? EMPTY_BOT_STATE_ATOM : forkBotStateAtom({ environmentId, input: {} }),
  );
  const state = AsyncResult.value(result).pipe(Option.getOrNull);
  const loading = AsyncResult.isWaiting(result) && state === null;
  return { state, loading };
}

export function useAllQuietThreadShells() {
  return useAtomValue(environmentThreadShells.allQuietThreadShellsAtom);
}

export function useQuietBoardThreadShells() {
  return useAtomValue(environmentThreadShells.quietThreadShellsAtom);
}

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

export function useBoardNeedsYouCount(): number {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { snapshot } = useForkBoardSnapshot(masterEnvironmentId);
  const rawProjects = useProjects();
  const threads = useQuietBoardThreadShells();
  const { includeOrdinaryThreads } = useBoardPreferences();

  const excludedBotProjects = collectExcludedBotProjects({
    masterEnvironmentId,
    bots: snapshot?.bots ?? [],
    rawProjects,
  });

  return countBoardNeedsYou({
    tasks: snapshot?.tasks ?? [],
    threads,
    excludedBotProjects,
    includeOrdinaryThreads,
  });
}

export function useBotAttentionStatus(): BotAttentionStatus {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { state: botState } = useForkBotState(masterEnvironmentId);
  const threads = useAllQuietThreadShells();

  return deriveBotAttentionStatus({
    masterEnvironmentId,
    botProjectId: botState?.bot.projectId ?? null,
    threads,
  });
}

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
  return {
    tasks,
    enabledCount: tasks.filter((task) => task.enabled).length,
    timeZone: query.data?.timeZone,
    loading: query.isPending && query.data === null,
    canOperate,
  };
}

export interface MobileProjectedBoard {
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly snapshot: ForkBoardSnapshot | null;
  readonly loading: boolean;
  readonly bots: ReadonlyArray<ForkBotRecord>;
  readonly intakeSettings: ForkBoardIntakeSettings;
  readonly environments: ReadonlyArray<BoardEnvironmentInfo>;
  readonly projects: ReadonlyArray<BoardProjectInfo>;
  readonly projection: BoardProjectionResult;
  readonly threadGroupsEnabled: boolean;
  readonly effectiveThreadGroupId: string | null;
  readonly canOperate: boolean;
}

export function useIsBoardBotTabHidden(tab: "board" | "bot"): boolean {
  const prefResult = useAtomValue(mobilePreferencesAtom);
  const hidden = AsyncResult.isSuccess(prefResult)
    ? (prefResult.value.hiddenNavigationTabs ?? [])
    : [];
  return hidden.includes(tab);
}

export function useProjectedBoard(options?: {
  readonly unfiltered?: boolean;
}): MobileProjectedBoard {
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const { snapshot, loading } = useForkBoardSnapshot(masterEnvironmentId);
  const environments = useBoardEnvironments();
  const rawProjects = useProjects();
  const threads = useQuietBoardThreadShells();
  const nowMs = useNowMinuteMs();
  const groupingSettings = useMobileProjectGroupingSettings();
  const threadGroupsEnabled = useAtomValue(anyEnvironmentThreadGroupsEnabledAtom);
  const canOperate = useEnvironmentScope(masterEnvironmentId, AuthOrchestrationOperateScope);

  const filters = useAtomValue(mobileBoardFiltersAtom);
  const { includeOrdinaryThreads, doneWindow } = useBoardPreferences();

  const hasAnyThreadGroups = threads.some(
    (thread) => thread.deletedAt === null && thread.group != null,
  );
  const effectiveThreadGroupId =
    filters.threadGroupId === null
      ? null
      : filters.threadGroupId === BOARD_UNGROUPED_THREAD_GROUP_ID
        ? threadGroupsEnabled || hasAnyThreadGroups
          ? BOARD_UNGROUPED_THREAD_GROUP_ID
          : null
        : threads.some(
              (thread) => thread.deletedAt === null && thread.group?.id === filters.threadGroupId,
            )
          ? filters.threadGroupId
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
    { label: string; memberKeys: Set<string>; projectIds: Set<string> }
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
    } else {
      projectsByKey.set(key, {
        label: project.title,
        memberKeys: new Set([boardProjectMemberKey(project.environmentId, project.id)]),
        projectIds: new Set([project.id]),
      });
    }
  }
  const projects: Array<BoardProjectInfo> = [];
  for (const [key, value] of projectsByKey.entries()) {
    projects.push({
      projectKey: key,
      label: value.label,
      memberKeys: value.memberKeys,
      projectIds: value.projectIds,
    });
  }

  const baseInput = {
    tasks: snapshot?.tasks ?? [],
    enrichmentStatuses: snapshot?.enrichmentStatuses,
    threads,
    environments,
    projects,
    excludedBotProjects,
    nowMs: Number.isFinite(nowMs) ? nowMs : undefined,
  };
  const unfiltered = options?.unfiltered === true;
  const effectiveFilters = unfiltered
    ? {
        projectKey: null,
        environmentId: null,
        threadGroupId: null,
        includeOrdinaryThreads: true,
        doneWindow,
        query: "",
      }
    : {
        projectKey: filters.projectKey,
        environmentId: filters.filterEnvironmentId,
        threadGroupId: effectiveThreadGroupId,
        includeOrdinaryThreads,
        doneWindow,
        query: filters.query,
      };
  const initialProjection = projectBoard({
    ...baseInput,
    filters: effectiveFilters,
  });
  const resolvedThreadGroupId =
    !unfiltered &&
    effectiveThreadGroupId !== null &&
    effectiveThreadGroupId !== BOARD_UNGROUPED_THREAD_GROUP_ID &&
    !initialProjection.threadGroupOptions.some((option) => option.id === effectiveThreadGroupId)
      ? null
      : effectiveThreadGroupId;
  const projection =
    unfiltered || resolvedThreadGroupId === effectiveThreadGroupId
      ? initialProjection
      : projectBoard({
          ...baseInput,
          filters: {
            ...effectiveFilters,
            threadGroupId: resolvedThreadGroupId,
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
    projection,
    threadGroupsEnabled,
    effectiveThreadGroupId: resolvedThreadGroupId,
    canOperate,
  };
}
