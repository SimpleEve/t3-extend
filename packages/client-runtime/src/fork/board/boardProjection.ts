import {
  FORK_BOT_PROJECT_ID_PREFIX,
  isForkBotProjectId,
  type EnvironmentId,
  type ForkBoardActiveStage,
  type ForkBoardEnrichmentStatus,
  type ForkBoardStage,
  type ForkBoardTask,
  type ForkBoardTaskKind,
  type ForkBoardTaskLink,
  type ProjectId,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../../environment/scoped.ts";
import { threadKey } from "../../state/entities.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "../../state/models.ts";
import { hasUnseenRunFailure } from "../../state/threadSettled.ts";
import { movedThreadCopyKeys } from "../../state/threadShell.ts";
import { hasUnseenCompletion } from "../../state/threadStatus.ts";

export type BoardLaneId = "todo" | "doing" | "review" | "done";

export const BOARD_UNGROUPED_THREAD_GROUP_ID = "__ungrouped__" as const;

export type BoardDoneWindow = "6h" | "24h" | "3d" | "7d";

export type BoardBlockerKind = "approval" | "user_input" | "subagent" | "plan_ready" | "manual";

export type BoardCardRunStatus =
  | "needs_approval"
  | "needs_input"
  | "needs_decision"
  | "plan_ready"
  | "unseen_failed"
  | "unseen_done"
  | "ready_for_review"
  | "working"
  | "waiting_bg"
  | "failed"
  | "done"
  | "unstarted";

const DONE_WINDOW_MS: Readonly<Record<BoardDoneWindow, number>> = {
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "3d": 3 * 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

export interface BoardEnvironmentInfo {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly shortLabel: string;
  readonly connected: boolean;
}

export interface BoardProjectInfo {
  readonly projectKey: string;
  readonly label: string;
  readonly memberKeys: ReadonlySet<string>;
  readonly projectIds?: ReadonlySet<string> | undefined;
}

export interface BoardLinkedThreadView {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly environmentShortLabel: string;
  readonly threadId: ThreadId;
  readonly role: ForkBoardTaskLink["role"];
  readonly thread: EnvironmentThreadShell | null;
  readonly title: string;
  readonly providerInstanceId: string | null;
  readonly model: string | null;
  readonly isWorking: boolean;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly hasPendingSubagentRequest: boolean;
  readonly hasPlanReady: boolean;
  readonly hasBackgroundWait: boolean;
  readonly hasUnseenCompletion: boolean;
  readonly hasUnseenFailure: boolean;
  readonly isFailed: boolean;
  readonly completedAt: string | null;
  readonly updatedAt: string | null;
}

export interface BoardBlocker {
  readonly kind: BoardBlockerKind;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly reason: string | null;
}

export interface BoardCard {
  readonly key: string;
  readonly kind: "task" | "ordinary";
  readonly lane: BoardLaneId;
  readonly underlyingStage: ForkBoardActiveStage;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly projectKey: string | null;
  readonly projectLabel: string | null;
  readonly taskKind: ForkBoardTaskKind | null;
  readonly attachmentCount: number;
  readonly task: ForkBoardTask | null;
  readonly ordinaryThread: EnvironmentThreadShell | null;
  readonly linkedThreads: ReadonlyArray<BoardLinkedThreadView>;
  readonly blockers: ReadonlyArray<BoardBlocker>;
  readonly runStatus: BoardCardRunStatus;
  readonly enrichmentStatus: ForkBoardEnrichmentStatus | null;
  readonly providerInstanceId: string | null;
  readonly modelLabel: string | null;
  readonly hostShortLabels: ReadonlyArray<string>;
  readonly hostEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly primaryThreadRef: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  } | null;
  readonly threadGroups: ReadonlyArray<ThreadGroup>;
  readonly completedAt: string | null;
  readonly updatedAt: string;
}

export interface BoardProjectOption {
  readonly projectKey: string;
  readonly label: string;
  readonly count: number;
}

export interface BoardThreadGroupOption {
  readonly id: string;
  readonly name: string;
  readonly icon?: ThreadGroup["icon"];
  readonly count: number;
}

export interface BoardProjectGroup {
  readonly projectKey: string | null;
  readonly label: string;
  readonly count: number;
  readonly lanes: Readonly<Record<BoardLaneId, ReadonlyArray<BoardCard>>>;
}

export interface BoardProjectionResult {
  readonly lanes: Readonly<Record<BoardLaneId, ReadonlyArray<BoardCard>>>;
  readonly archived: ReadonlyArray<BoardCard>;
  readonly olderDone: ReadonlyArray<BoardCard>;
  readonly needsYouCount: number;
  readonly totalActiveCount: number;
  readonly projectOptions: ReadonlyArray<BoardProjectOption>;
  readonly threadGroupOptions: ReadonlyArray<BoardThreadGroupOption>;
  readonly projectGroups: ReadonlyArray<BoardProjectGroup>;
}

export interface BoardFilterOptions {
  readonly projectKey: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly threadGroupId?: string | null | undefined;
  readonly includeOrdinaryThreads: boolean;
  readonly doneWindow: BoardDoneWindow;
  readonly query?: string | undefined;
}

export interface ProjectBoardInput {
  readonly tasks: ReadonlyArray<ForkBoardTask>;
  readonly enrichmentStatuses?: ReadonlyArray<ForkBoardEnrichmentStatus> | undefined;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environments: ReadonlyArray<BoardEnvironmentInfo>;
  readonly projects: ReadonlyArray<BoardProjectInfo>;
  readonly excludedBotProjects?: ReadonlySet<string> | undefined;
  readonly localLastVisitedAtByKey?: Readonly<Record<string, string | undefined>> | undefined;
  readonly nowMs?: number | undefined;
  readonly filters: BoardFilterOptions;
}

function boardThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}:${threadId}`;
}

function collectLinkedThreadKeys(tasks: ReadonlyArray<ForkBoardTask>): ReadonlySet<string> {
  const keys = new Set<string>();
  // Archived tasks still own their links, so those chats must not resurface as ordinary cards.
  for (const task of tasks) {
    for (const link of task.links) {
      keys.add(boardThreadKey(link.environmentId, link.threadId));
    }
  }
  return keys;
}

export function boardProjectMemberKey(environmentId: EnvironmentId, projectId: ProjectId): string {
  return `${environmentId}:${projectId}`;
}

export function shortenEnvironmentLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- hardware model abbreviations
  if (/mac[\s_-]*mini/iu.test(trimmed)) return "Mini";
  if (/macbook[\s_-]*pro/iu.test(trimmed)) return "MBP";
  if (/macbook[\s_-]*air/iu.test(trimmed)) return "MBA";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- hardware model abbreviations
  if (/mac[\s_-]*studio/iu.test(trimmed)) return "Studio";
  if (trimmed.length <= 10) return trimmed;
  return trimmed.slice(0, 10);
}

function formatShortModelName(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  const tail = trimmed.split("/").at(-1) ?? trimmed;
  return tail.length > 26 ? `${tail.slice(0, 25)}…` : tail;
}

function compareIsoDesc(left: string, right: string): number {
  if (left === right) return 0;
  return left > right ? -1 : 1;
}

function normalizeActiveStage(stage: ForkBoardStage): ForkBoardActiveStage {
  if (stage === "doing" || stage === "done") return stage;
  return "todo";
}

function resolveEffectiveLastVisitedAt(
  thread: EnvironmentThreadShell,
  localLastVisitedAtByKey: Readonly<Record<string, string | undefined>> | undefined,
): string | null {
  const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const localVisited = localLastVisitedAtByKey?.[key] ?? null;
  const serverVisited = thread.lastVisitedAt ?? null;
  if (serverVisited === null) return localVisited;
  if (localVisited === null) return serverVisited;
  return localVisited > serverVisited ? localVisited : serverVisited;
}

function isThreadPlanReady(thread: EnvironmentThreadShell, isWorking: boolean): boolean {
  if (isWorking || thread.hasPendingUserInput) return false;
  if (thread.interactionMode !== "plan" || !thread.hasActionableProposedPlan) return false;
  return thread.latestRun?.completedAt != null;
}

function isOrdinaryThreadEligible(
  thread: EnvironmentThreadShell,
  excludedBotProjects: ReadonlySet<string> | undefined,
): boolean {
  if (thread.deletedAt !== null) return false;
  if (thread.archivedAt !== null) return false;
  if (thread.settledAt !== null && thread.settledOverride !== "active") return false;
  if (thread.snoozedUntil !== null) return false;
  if (
    thread.lineage.relationshipToParent === "subagent" ||
    thread.lineage.sideChat === true ||
    thread.lineage.workflowStep === true
  ) {
    return false;
  }
  if (thread.delegatedFrom !== null) return false;
  if (thread.workflowRun !== null) return false;
  if (isForkBotProjectId(thread.projectId)) return false;
  if (
    excludedBotProjects !== undefined &&
    excludedBotProjects.has(boardProjectMemberKey(thread.environmentId, thread.projectId))
  ) {
    return false;
  }
  return true;
}

function buildLinkedThreadView(
  link: ForkBoardTaskLink,
  thread: EnvironmentThreadShell | null,
  envById: ReadonlyMap<EnvironmentId, BoardEnvironmentInfo>,
  localLastVisitedAtByKey: Readonly<Record<string, string | undefined>> | undefined,
): BoardLinkedThreadView {
  const env = envById.get(link.environmentId);
  const envLabel = env?.label ?? link.environmentId;
  const envShort = env?.shortLabel ?? shortenEnvironmentLabel(envLabel);
  const hasPendingApprovals = thread?.hasPendingApprovals === true;
  const hasPendingUserInput = thread?.hasPendingUserInput === true;
  const hasPendingSubagentRequest = thread?.pendingSubagentRequest != null;
  const hasBackgroundWait =
    thread !== null &&
    ((thread.pendingBackgroundTasks?.length ?? 0) > 0 || thread.blockedOnThreadWait === true);
  const isWorking =
    thread !== null && (threadRuntimeIsActive(thread.runtime) || thread.remoteWorking === true);
  const isFailed = thread?.runtime?.status === "failed";
  const hasPlanReady = thread !== null && isThreadPlanReady(thread, isWorking);

  const effectiveLastVisitedAt =
    thread !== null ? resolveEffectiveLastVisitedAt(thread, localLastVisitedAtByKey) : null;
  const visitSnapshot =
    thread !== null
      ? {
          latestRun: thread.latestRun,
          lastVisitedAt: effectiveLastVisitedAt,
        }
      : null;

  const unseenFailure =
    visitSnapshot !== null &&
    !isWorking &&
    !hasBackgroundWait &&
    hasUnseenRunFailure(visitSnapshot);
  const unseenCompletion =
    visitSnapshot !== null &&
    !isWorking &&
    !hasBackgroundWait &&
    !unseenFailure &&
    hasUnseenCompletion(visitSnapshot);

  return {
    environmentId: link.environmentId,
    environmentLabel: envLabel,
    environmentShortLabel: envShort,
    threadId: link.threadId,
    role: link.role,
    thread,
    title: thread?.title ?? link.threadId,
    providerInstanceId: thread?.modelSelection?.instanceId ?? thread?.providerInstanceId ?? null,
    model: thread?.modelSelection?.model ?? null,
    isWorking,
    hasPendingApprovals,
    hasPendingUserInput,
    hasPendingSubagentRequest,
    hasPlanReady,
    hasBackgroundWait,
    hasUnseenCompletion: unseenCompletion,
    hasUnseenFailure: unseenFailure,
    isFailed,
    completedAt: thread?.latestRun?.completedAt ?? null,
    updatedAt: thread?.updatedAt ?? null,
  };
}

function collectBlockers(
  linkedThreads: ReadonlyArray<BoardLinkedThreadView>,
  manualNeedsYou: boolean,
  manualNeedsYouReason: string | null,
): ReadonlyArray<BoardBlocker> {
  const blockers: Array<BoardBlocker> = [];
  for (const linked of linkedThreads) {
    if (linked.hasPendingApprovals) {
      blockers.push({
        kind: "approval",
        environmentId: linked.environmentId,
        threadId: linked.threadId,
        reason: null,
      });
    }
    if (linked.hasPendingUserInput) {
      blockers.push({
        kind: "user_input",
        environmentId: linked.environmentId,
        threadId: linked.threadId,
        reason: null,
      });
    }
    if (linked.hasPendingSubagentRequest) {
      blockers.push({
        kind: "subagent",
        environmentId: linked.environmentId,
        threadId: linked.threadId,
        reason: linked.thread?.pendingSubagentRequest ?? null,
      });
    }
    if (linked.hasPlanReady) {
      blockers.push({
        kind: "plan_ready",
        environmentId: linked.environmentId,
        threadId: linked.threadId,
        reason: null,
      });
    }
  }
  if (manualNeedsYou) {
    blockers.push({
      kind: "manual",
      environmentId: null,
      threadId: null,
      reason: manualNeedsYouReason,
    });
  }
  return blockers;
}

function hasFormalTaskAwaitingReview(
  task: ForkBoardTask,
  linkedThreads: ReadonlyArray<BoardLinkedThreadView>,
): boolean {
  if (linkedThreads.length === 0) return false;
  const taskUpdatedMs = Date.parse(task.updatedAt);
  for (const linked of linkedThreads) {
    if (linked.hasUnseenCompletion || linked.hasUnseenFailure) return true;
    if (linked.completedAt !== null) {
      const completedMs = Date.parse(linked.completedAt);
      if (
        Number.isFinite(completedMs) &&
        (!Number.isFinite(taskUpdatedMs) || completedMs >= taskUpdatedMs)
      ) {
        return true;
      }
    }
  }
  return false;
}

function deriveBlockerStatus(blockers: ReadonlyArray<BoardBlocker>): BoardCardRunStatus | null {
  if (
    blockers.some(
      (blocker) =>
        blocker.kind === "approval" ||
        (blocker.kind === "subagent" && blocker.reason !== "user_input"),
    )
  ) {
    return "needs_approval";
  }
  if (
    blockers.some(
      (blocker) =>
        blocker.kind === "user_input" ||
        (blocker.kind === "subagent" && blocker.reason === "user_input"),
    )
  ) {
    return "needs_input";
  }
  if (blockers.some((blocker) => blocker.kind === "plan_ready")) {
    return "plan_ready";
  }
  if (blockers.some((blocker) => blocker.kind === "manual")) {
    return "needs_decision";
  }
  return null;
}

function isWithinCutoff(iso: string | null, cutoffMs: number | null): boolean {
  if (cutoffMs === null) return true;
  if (!iso) return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed >= cutoffMs;
}

function reviewRank(status: BoardCardRunStatus): number {
  switch (status) {
    case "needs_approval":
    case "needs_input":
    case "plan_ready":
      return 0;
    case "needs_decision":
      return 1;
    case "unseen_failed":
      return 2;
    case "ready_for_review":
    case "unseen_done":
      return 3;
    default:
      return 4;
  }
}

function doingRank(status: BoardCardRunStatus): number {
  if (status === "working" || status === "waiting_bg") return 0;
  if (status === "failed") return 1;
  return 2;
}

const TASK_KIND_SEARCH_ALIASES: Readonly<Record<ForkBoardTaskKind, string>> = {
  feature: "feature feat 功能 新功能",
  bug: "bug fix defect 缺陷 修复 报错",
  improvement: "improvement improve refactor optimize 优化 改进 重构",
  chore: "chore docs release 杂项 文档 运维",
  research: "research spike 调研 研究",
};

function matchesFilters(card: BoardCard, filters: BoardFilterOptions): boolean {
  if (filters.projectKey !== null && card.projectKey !== filters.projectKey) {
    return false;
  }
  if (filters.environmentId !== null) {
    const matchesEnv =
      card.hostEnvironmentIds.includes(filters.environmentId) ||
      card.task?.preferredEnvironmentId === filters.environmentId;
    if (!matchesEnv) return false;
  }
  if (filters.threadGroupId != null) {
    if (filters.threadGroupId === BOARD_UNGROUPED_THREAD_GROUP_ID) {
      if (card.threadGroups.length > 0) return false;
    } else if (!card.threadGroups.some((group) => group.id === filters.threadGroupId)) {
      return false;
    }
  }
  const query = filters.query?.trim().toLowerCase();
  if (query && query.length > 0) {
    const haystack = [
      card.code,
      card.title,
      card.description,
      card.projectLabel ?? "",
      card.taskKind !== null ? TASK_KIND_SEARCH_ALIASES[card.taskKind] : "",
      ...card.threadGroups.map((group) => group.name),
      ...card.hostShortLabels,
      card.modelLabel ?? "",
    ]
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  return true;
}

function collectCanonicalThreadGroups(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyMap<string, ThreadGroup> {
  const canonical = new Map<string, ThreadGroup>();
  // Prefer unarchived members and ones carrying an explicit icon (older clients may omit icons).
  for (const thread of threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null || !thread.group) continue;
    const existing = canonical.get(thread.group.id);
    if (!existing || (!existing.icon && thread.group.icon)) {
      canonical.set(thread.group.id, thread.group);
    }
  }
  for (const thread of threads) {
    if (thread.deletedAt !== null || thread.archivedAt === null || !thread.group) continue;
    const existing = canonical.get(thread.group.id);
    if (!existing || (!existing.icon && thread.group.icon)) {
      canonical.set(thread.group.id, thread.group);
    }
  }
  return canonical;
}

function collectTaskThreadGroups(
  task: ForkBoardTask,
  linkedThreads: ReadonlyArray<BoardLinkedThreadView>,
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  canonicalGroups: ReadonlyMap<string, ThreadGroup>,
): ReadonlyArray<ThreadGroup> {
  const seen = new Set<string>();
  const groups: Array<ThreadGroup> = [];
  const append = (group: ThreadGroup | null | undefined) => {
    if (!group || seen.has(group.id)) return;
    seen.add(group.id);
    groups.push(canonicalGroups.get(group.id) ?? group);
  };

  for (const linked of linkedThreads) {
    append(linked.thread?.group);
  }
  if (
    linkedThreads.length === 0 &&
    task.sourceEnvironmentId != null &&
    task.sourceThreadId != null
  ) {
    const sourceThread = threadByKey.get(
      boardThreadKey(task.sourceEnvironmentId, task.sourceThreadId),
    );
    append(sourceThread?.group);
  }
  return groups;
}

function isThreadGroupPickerCandidate(
  thread: EnvironmentThreadShell,
  excludedBotProjects: ReadonlySet<string> | undefined,
): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  if (
    thread.lineage.relationshipToParent === "subagent" ||
    thread.lineage.sideChat === true ||
    thread.lineage.workflowStep === true
  ) {
    return false;
  }
  if (thread.delegatedFrom !== null) return false;
  if (thread.workflowRun !== null) return false;
  if (thread.projectId.startsWith(FORK_BOT_PROJECT_ID_PREFIX)) return false;
  if (
    excludedBotProjects !== undefined &&
    excludedBotProjects.has(boardProjectMemberKey(thread.environmentId, thread.projectId))
  ) {
    return false;
  }
  return true;
}

function emptyLanes(): Record<BoardLaneId, Array<BoardCard>> {
  return {
    todo: [],
    doing: [],
    review: [],
    done: [],
  };
}

export interface CountBoardNeedsYouInput {
  readonly tasks: ReadonlyArray<ForkBoardTask>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly excludedBotProjects?: ReadonlySet<string> | undefined;
  readonly localLastVisitedAtByKey?: Readonly<Record<string, string | undefined>> | undefined;
  readonly includeOrdinaryThreads: boolean;
}

/** Lightweight unfiltered Needs Review count for persistent navigation badges. */
export function countBoardNeedsYou(input: CountBoardNeedsYouInput): number {
  const envById = new Map<EnvironmentId, BoardEnvironmentInfo>();
  const threadByKey = new Map<string, EnvironmentThreadShell>();
  for (const thread of input.threads) {
    if (thread.deletedAt === null) {
      threadByKey.set(boardThreadKey(thread.environmentId, thread.id), thread);
    }
  }

  let count = 0;

  for (const task of input.tasks) {
    if (task.stage === "archived") continue;
    const linkedThreads = task.links.map((link) => {
      const key = boardThreadKey(link.environmentId, link.threadId);
      return buildLinkedThreadView(
        link,
        threadByKey.get(key) ?? null,
        envById,
        input.localLastVisitedAtByKey,
      );
    });
    const blockers = collectBlockers(linkedThreads, task.manualNeedsYou, task.manualNeedsYouReason);
    if (blockers.length > 0) {
      count += 1;
      continue;
    }
    const isActivelyRunning = linkedThreads.some(
      (entry) => entry.isWorking || entry.hasBackgroundWait,
    );
    if (isActivelyRunning) continue;
    if (
      normalizeActiveStage(task.stage) === "doing" &&
      hasFormalTaskAwaitingReview(task, linkedThreads)
    ) {
      count += 1;
    }
  }

  if (input.includeOrdinaryThreads) {
    const linkedThreadKeys = collectLinkedThreadKeys(input.tasks);
    const movedCopies = movedThreadCopyKeys(input.threads);
    for (const thread of input.threads) {
      const key = boardThreadKey(thread.environmentId, thread.id);
      if (linkedThreadKeys.has(key)) continue;
      if (
        movedCopies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
      ) {
        continue;
      }
      if (!isOrdinaryThreadEligible(thread, input.excludedBotProjects)) continue;
      const linked = buildLinkedThreadView(
        {
          taskId: `ordinary:${key}`,
          environmentId: thread.environmentId,
          threadId: thread.id,
          role: "primary",
          createdAt: thread.createdAt,
        },
        thread,
        envById,
        input.localLastVisitedAtByKey,
      );
      const blockers = collectBlockers([linked], false, null);
      if (blockers.length > 0) {
        count += 1;
        continue;
      }
      if (linked.isWorking || linked.hasBackgroundWait) continue;
      if (linked.hasUnseenCompletion || linked.hasUnseenFailure) {
        count += 1;
      }
    }
  }

  return count;
}

export function projectBoard(input: ProjectBoardInput): BoardProjectionResult {
  const envById = new Map<EnvironmentId, BoardEnvironmentInfo>();
  for (const env of input.environments) {
    envById.set(env.environmentId, env);
  }

  const projectByMemberKey = new Map<string, BoardProjectInfo>();
  const projectByKey = new Map<string, BoardProjectInfo>();
  const projectByRawId = new Map<string, BoardProjectInfo>();
  for (const project of input.projects) {
    projectByKey.set(project.projectKey, project);
    for (const memberKey of project.memberKeys) {
      projectByMemberKey.set(memberKey, project);
    }
    if (project.projectIds !== undefined) {
      for (const rawId of project.projectIds) {
        if (!projectByRawId.has(rawId)) {
          projectByRawId.set(rawId, project);
        }
      }
    }
  }

  const threadByKey = new Map<string, EnvironmentThreadShell>();
  for (const thread of input.threads) {
    if (thread.deletedAt === null) {
      threadByKey.set(boardThreadKey(thread.environmentId, thread.id), thread);
    }
  }
  const canonicalGroups = collectCanonicalThreadGroups(input.threads);

  const enrichmentByTaskId = new Map<string, ForkBoardEnrichmentStatus>();
  for (const status of input.enrichmentStatuses ?? []) {
    enrichmentByTaskId.set(status.taskId, status);
  }

  const doneCutoffMs =
    input.nowMs !== undefined ? input.nowMs - DONE_WINDOW_MS[input.filters.doneWindow] : null;

  const allActiveCards: Array<BoardCard> = [];
  const archivedCards: Array<BoardCard> = [];
  const olderDoneCards: Array<BoardCard> = [];

  for (const task of input.tasks) {
    const isArchived = task.stage === "archived";
    const linkedThreads = task.links.map((link) => {
      const key = boardThreadKey(link.environmentId, link.threadId);
      return buildLinkedThreadView(
        link,
        threadByKey.get(key) ?? null,
        envById,
        input.localLastVisitedAtByKey,
      );
    });

    const primaryLinked =
      linkedThreads.find(
        (entry) =>
          entry.hasPendingApprovals ||
          entry.hasPendingUserInput ||
          entry.hasPendingSubagentRequest ||
          entry.hasPlanReady,
      ) ??
      linkedThreads.find((entry) => entry.isWorking || entry.hasBackgroundWait) ??
      linkedThreads.find((entry) => entry.hasUnseenFailure || entry.hasUnseenCompletion) ??
      linkedThreads[0] ??
      null;

    const hostEnvIds: Array<EnvironmentId> = [];
    for (const linked of linkedThreads) {
      if (!hostEnvIds.includes(linked.environmentId)) hostEnvIds.push(linked.environmentId);
    }
    if (hostEnvIds.length === 0 && task.preferredEnvironmentId !== null) {
      hostEnvIds.push(task.preferredEnvironmentId);
    }
    const hostShortLabels = hostEnvIds.map((envId) => {
      const env = envById.get(envId);
      return env?.shortLabel ?? shortenEnvironmentLabel(envId);
    });

    const matchedProject =
      (task.projectKey !== null
        ? (projectByKey.get(task.projectKey) ?? projectByRawId.get(task.projectKey))
        : undefined) ??
      (primaryLinked?.thread
        ? projectByMemberKey.get(
            boardProjectMemberKey(primaryLinked.environmentId, primaryLinked.thread.projectId),
          )
        : undefined);

    const projectKey = matchedProject?.projectKey ?? task.projectKey ?? null;
    const projectLabel = task.projectLabel ?? matchedProject?.label ?? null;
    const taskThreadGroups = collectTaskThreadGroups(
      task,
      linkedThreads,
      threadByKey,
      canonicalGroups,
    );

    if (isArchived) {
      archivedCards.push({
        key: task.id,
        kind: "task",
        lane: "done",
        underlyingStage: "done",
        code: task.code,
        title: task.title,
        description: task.description,
        projectKey,
        projectLabel,
        taskKind: task.taskKind ?? null,
        attachmentCount: task.attachments?.length ?? 0,
        task,
        ordinaryThread: null,
        linkedThreads,
        blockers: [],
        runStatus: "done",
        enrichmentStatus: null,
        providerInstanceId: primaryLinked?.providerInstanceId ?? null,
        modelLabel: formatShortModelName(primaryLinked?.model),
        hostShortLabels,
        hostEnvironmentIds: hostEnvIds,
        primaryThreadRef: primaryLinked
          ? { environmentId: primaryLinked.environmentId, threadId: primaryLinked.threadId }
          : null,
        threadGroups: taskThreadGroups,
        completedAt: task.completedAt ?? task.archivedAt ?? task.updatedAt,
        updatedAt: task.updatedAt,
      });
      continue;
    }

    const underlyingStage = normalizeActiveStage(task.stage);
    const blockers = collectBlockers(linkedThreads, task.manualNeedsYou, task.manualNeedsYouReason);
    const blockerStatus = deriveBlockerStatus(blockers);
    const isWorking = linkedThreads.some((entry) => entry.isWorking);
    const hasBackgroundWait = linkedThreads.some((entry) => entry.hasBackgroundWait);
    const isActivelyRunning = isWorking || hasBackgroundWait;

    let latestUpdate = task.updatedAt;
    for (const entry of linkedThreads) {
      if (entry.updatedAt !== null && entry.updatedAt > latestUpdate) {
        latestUpdate = entry.updatedAt;
      }
    }

    let lane: BoardLaneId;
    let runStatus: BoardCardRunStatus;
    const completedAt = task.completedAt ?? (underlyingStage === "done" ? task.updatedAt : null);

    if (blockerStatus !== null) {
      lane = "review";
      runStatus = blockerStatus;
    } else if (isActivelyRunning) {
      lane = "doing";
      runStatus = isWorking ? "working" : "waiting_bg";
    } else if (underlyingStage === "done") {
      lane = "done";
      runStatus = "done";
    } else if (underlyingStage === "doing" && hasFormalTaskAwaitingReview(task, linkedThreads)) {
      lane = "review";
      runStatus = linkedThreads.some((entry) => entry.hasUnseenFailure || entry.isFailed)
        ? "unseen_failed"
        : "ready_for_review";
    } else if (underlyingStage === "doing") {
      lane = "doing";
      runStatus = linkedThreads.some((entry) => entry.isFailed) ? "failed" : "unstarted";
    } else {
      lane = "todo";
      runStatus = "unstarted";
    }

    const card: BoardCard = {
      key: task.id,
      kind: "task",
      lane,
      underlyingStage,
      code: task.code,
      title: task.title,
      description: task.description,
      projectKey,
      projectLabel,
      taskKind: task.taskKind ?? null,
      attachmentCount: task.attachments?.length ?? 0,
      task,
      ordinaryThread: null,
      linkedThreads,
      blockers,
      runStatus,
      enrichmentStatus: enrichmentByTaskId.get(task.id) ?? null,
      providerInstanceId: primaryLinked?.providerInstanceId ?? null,
      modelLabel: formatShortModelName(primaryLinked?.model),
      hostShortLabels,
      hostEnvironmentIds: hostEnvIds,
      primaryThreadRef: primaryLinked
        ? { environmentId: primaryLinked.environmentId, threadId: primaryLinked.threadId }
        : null,
      threadGroups: taskThreadGroups,
      completedAt,
      updatedAt: latestUpdate,
    };

    if (lane === "done" && !isWithinCutoff(completedAt ?? latestUpdate, doneCutoffMs)) {
      olderDoneCards.push(card);
    } else {
      allActiveCards.push(card);
    }
  }

  if (input.filters.includeOrdinaryThreads) {
    const linkedThreadKeys = collectLinkedThreadKeys(input.tasks);
    const movedCopies = movedThreadCopyKeys(input.threads);
    for (const thread of input.threads) {
      const key = boardThreadKey(thread.environmentId, thread.id);
      if (linkedThreadKeys.has(key)) continue;
      if (
        movedCopies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
      ) {
        continue;
      }
      if (!isOrdinaryThreadEligible(thread, input.excludedBotProjects)) continue;

      const syntheticLink: ForkBoardTaskLink = {
        taskId: `ordinary:${key}`,
        environmentId: thread.environmentId,
        threadId: thread.id,
        role: "primary",
        createdAt: thread.createdAt,
      };
      const linked = buildLinkedThreadView(
        syntheticLink,
        thread,
        envById,
        input.localLastVisitedAtByKey,
      );
      const blockers = collectBlockers([linked], false, null);
      const blockerStatus = deriveBlockerStatus(blockers);
      const isActivelyRunning = linked.isWorking || linked.hasBackgroundWait;
      const finishedAt = linked.completedAt ?? thread.updatedAt;

      let lane: BoardLaneId;
      let runStatus: BoardCardRunStatus;
      let underlyingStage: ForkBoardActiveStage;

      if (blockerStatus !== null) {
        lane = "review";
        runStatus = blockerStatus;
        underlyingStage = "doing";
      } else if (isActivelyRunning) {
        lane = "doing";
        runStatus = linked.isWorking ? "working" : "waiting_bg";
        underlyingStage = "doing";
      } else if (linked.hasUnseenFailure) {
        lane = "review";
        runStatus = "unseen_failed";
        underlyingStage = "doing";
      } else if (linked.hasUnseenCompletion) {
        lane = "review";
        runStatus = "unseen_done";
        underlyingStage = "done";
      } else {
        if (!isWithinCutoff(finishedAt, doneCutoffMs)) continue;
        lane = "done";
        runStatus = linked.isFailed ? "failed" : "done";
        underlyingStage = "done";
      }

      const matchedProject = projectByMemberKey.get(
        boardProjectMemberKey(thread.environmentId, thread.projectId),
      );

      allActiveCards.push({
        key: `ordinary:${key}`,
        kind: "ordinary",
        lane,
        underlyingStage,
        code: "",
        title: thread.title,
        description: thread.branch ?? "",
        projectKey: matchedProject?.projectKey ?? null,
        projectLabel: matchedProject?.label ?? null,
        taskKind: null,
        attachmentCount: 0,
        task: null,
        ordinaryThread: thread,
        linkedThreads: [linked],
        blockers,
        runStatus,
        enrichmentStatus: null,
        providerInstanceId: linked.providerInstanceId,
        modelLabel: formatShortModelName(linked.model),
        hostShortLabels: [linked.environmentShortLabel],
        hostEnvironmentIds: [thread.environmentId],
        primaryThreadRef: { environmentId: thread.environmentId, threadId: thread.id },
        threadGroups: thread.group ? [canonicalGroups.get(thread.group.id) ?? thread.group] : [],
        completedAt: lane === "done" || runStatus === "unseen_done" ? finishedAt : null,
        updatedAt: thread.updatedAt,
      });
    }
  }

  // Compute project and thread-group filter options before applying filters so pickers never hide siblings.
  const projectCounts = new Map<string, { label: string; count: number }>();
  for (const project of input.projects) {
    projectCounts.set(project.projectKey, { label: project.label, count: 0 });
  }
  for (const card of allActiveCards) {
    if (card.projectKey === null) continue;
    const entry = projectCounts.get(card.projectKey);
    if (entry) {
      entry.count += 1;
    } else {
      projectCounts.set(card.projectKey, {
        label: card.projectLabel ?? card.projectKey,
        count: 1,
      });
    }
  }
  const projectOptions: Array<BoardProjectOption> = [...projectCounts.entries()]
    .map(([projectKey, info]) => ({ projectKey, label: info.label, count: info.count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));

  const threadGroupCounts = new Map<string, { group: ThreadGroup; count: number }>();
  for (const thread of input.threads) {
    if (!thread.group || thread.settledOverride === "settled") continue;
    if (!isThreadGroupPickerCandidate(thread, input.excludedBotProjects)) continue;
    if (!threadGroupCounts.has(thread.group.id)) {
      threadGroupCounts.set(thread.group.id, {
        group: canonicalGroups.get(thread.group.id) ?? thread.group,
        count: 0,
      });
    }
  }
  for (const card of allActiveCards) {
    for (const group of card.threadGroups) {
      const entry = threadGroupCounts.get(group.id);
      if (entry) {
        entry.count += 1;
      } else {
        threadGroupCounts.set(group.id, {
          group: canonicalGroups.get(group.id) ?? group,
          count: 1,
        });
      }
    }
  }
  const threadGroupOptions: Array<BoardThreadGroupOption> = [...threadGroupCounts.values()]
    .map(({ group, count }) => ({
      id: group.id,
      name: group.name,
      ...(group.icon !== undefined ? { icon: group.icon } : {}),
      count,
    }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));

  const filteredActive = allActiveCards.filter((card) => matchesFilters(card, input.filters));
  const filteredArchived = archivedCards
    .filter((card) => matchesFilters(card, input.filters))
    .sort((left, right) => compareIsoDesc(left.updatedAt, right.updatedAt));
  const filteredOlderDone = olderDoneCards
    .filter((card) => matchesFilters(card, input.filters))
    .sort((left, right) =>
      compareIsoDesc(left.completedAt ?? left.updatedAt, right.completedAt ?? right.updatedAt),
    );

  const sortLaneCards = (laneId: BoardLaneId, cards: Array<BoardCard>) => {
    if (laneId === "todo") {
      cards.sort(
        (left, right) =>
          (left.task?.sortOrder ?? Number.MAX_SAFE_INTEGER) -
            (right.task?.sortOrder ?? Number.MAX_SAFE_INTEGER) ||
          compareIsoDesc(left.updatedAt, right.updatedAt),
      );
      return;
    }
    if (laneId === "doing") {
      cards.sort(
        (left, right) =>
          doingRank(left.runStatus) - doingRank(right.runStatus) ||
          compareIsoDesc(left.updatedAt, right.updatedAt),
      );
      return;
    }
    if (laneId === "review") {
      cards.sort(
        (left, right) =>
          reviewRank(left.runStatus) - reviewRank(right.runStatus) ||
          compareIsoDesc(left.updatedAt, right.updatedAt),
      );
      return;
    }
    cards.sort((left, right) =>
      compareIsoDesc(left.completedAt ?? left.updatedAt, right.completedAt ?? right.updatedAt),
    );
  };

  const lanes = emptyLanes();
  for (const card of filteredActive) {
    lanes[card.lane].push(card);
  }
  sortLaneCards("todo", lanes.todo);
  sortLaneCards("doing", lanes.doing);
  sortLaneCards("review", lanes.review);
  sortLaneCards("done", lanes.done);

  const groupsMap = new Map<
    string,
    {
      projectKey: string | null;
      label: string;
      lanes: Record<BoardLaneId, Array<BoardCard>>;
      count: number;
    }
  >();
  for (const card of filteredActive) {
    const groupKey = card.projectKey ?? "__unassigned__";
    let group = groupsMap.get(groupKey);
    if (!group) {
      group = {
        projectKey: card.projectKey,
        label: card.projectLabel ?? "",
        lanes: emptyLanes(),
        count: 0,
      };
      groupsMap.set(groupKey, group);
    }
    group.lanes[card.lane].push(card);
    group.count += 1;
  }
  for (const group of groupsMap.values()) {
    sortLaneCards("todo", group.lanes.todo);
    sortLaneCards("doing", group.lanes.doing);
    sortLaneCards("review", group.lanes.review);
    sortLaneCards("done", group.lanes.done);
  }

  const projectGroups: Array<BoardProjectGroup> = [...groupsMap.values()].sort((left, right) => {
    if (left.projectKey === null && right.projectKey !== null) return 1;
    if (left.projectKey !== null && right.projectKey === null) return -1;
    return right.lanes.review.length - left.lanes.review.length || right.count - left.count;
  });

  return {
    lanes,
    archived: filteredArchived,
    olderDone: filteredOlderDone,
    needsYouCount: lanes.review.length,
    totalActiveCount: filteredActive.length,
    projectOptions,
    threadGroupOptions,
    projectGroups,
  };
}

export type BoardLaneOrderSnapshot = Readonly<Record<BoardLaneId, ReadonlyArray<string>>>;

export const EMPTY_BOARD_LANE_ORDER: BoardLaneOrderSnapshot = {
  todo: [],
  doing: [],
  review: [],
  done: [],
};

const ALL_BOARD_LANES: ReadonlyArray<BoardLaneId> = ["todo", "doing", "review", "done"];

function reconcileLaneKeyOrder(
  laneId: BoardLaneId,
  previousKeys: ReadonlyArray<string>,
  nextCards: ReadonlyArray<BoardCard>,
): ReadonlyArray<string> {
  if (nextCards.length === 0) return [];
  const nextKeys = nextCards.map((card) => card.key);
  if (previousKeys.length === 0) return nextKeys;

  const present = new Set(nextKeys);
  const kept: Array<string> = [];
  const keptSet = new Set<string>();
  for (const key of previousKeys) {
    if (present.has(key) && !keptSet.has(key)) {
      kept.push(key);
      keptSet.add(key);
    }
  }
  const newlyEntered = nextKeys.filter((key) => !keptSet.has(key));
  // Keep user-created todo items visible at the top; append active/review/done newcomers so
  // cards already under the pointer never shift downward.
  return laneId === "todo" ? [...newlyEntered, ...kept] : [...kept, ...newlyEntered];
}

export function captureBoardLaneOrder(
  lanes: Readonly<Record<BoardLaneId, ReadonlyArray<BoardCard>>>,
): BoardLaneOrderSnapshot {
  return {
    todo: lanes.todo.map((card) => card.key),
    doing: lanes.doing.map((card) => card.key),
    review: lanes.review.map((card) => card.key),
    done: lanes.done.map((card) => card.key),
  };
}

/**
 * Preserves the existing visual order of cards already shown in each lane while the user stays
 * on the board, preventing active streaming or timestamp updates from reordering cards under the
 * pointer.
 */
export function reconcileBoardLaneOrder(
  previous: BoardLaneOrderSnapshot,
  nextLanes: Readonly<Record<BoardLaneId, ReadonlyArray<BoardCard>>>,
): BoardLaneOrderSnapshot {
  return {
    todo: reconcileLaneKeyOrder("todo", previous.todo, nextLanes.todo),
    doing: reconcileLaneKeyOrder("doing", previous.doing, nextLanes.doing),
    review: reconcileLaneKeyOrder("review", previous.review, nextLanes.review),
    done: reconcileLaneKeyOrder("done", previous.done, nextLanes.done),
  };
}

export function sameBoardLaneOrder(
  left: BoardLaneOrderSnapshot,
  right: BoardLaneOrderSnapshot,
): boolean {
  for (const laneId of ALL_BOARD_LANES) {
    const leftKeys = left[laneId];
    const rightKeys = right[laneId];
    if (leftKeys.length !== rightKeys.length) return false;
    for (let index = 0; index < leftKeys.length; index += 1) {
      if (leftKeys[index] !== rightKeys[index]) return false;
    }
  }
  return true;
}

function orderCardsByKeyList(
  cards: ReadonlyArray<BoardCard>,
  keyOrder: ReadonlyArray<string>,
): ReadonlyArray<BoardCard> {
  if (cards.length <= 1 || keyOrder.length === 0) return cards;
  const byKey = new Map<string, BoardCard>();
  for (const card of cards) {
    byKey.set(card.key, card);
  }
  const ordered: Array<BoardCard> = [];
  const used = new Set<string>();
  for (const key of keyOrder) {
    const card = byKey.get(key);
    if (card !== undefined) {
      ordered.push(card);
      used.add(key);
    }
  }
  for (const card of cards) {
    if (!used.has(card.key)) ordered.push(card);
  }
  return ordered;
}

export function applyBoardLaneOrder(
  lanes: Readonly<Record<BoardLaneId, ReadonlyArray<BoardCard>>>,
  order: BoardLaneOrderSnapshot,
): Readonly<Record<BoardLaneId, ReadonlyArray<BoardCard>>> {
  return {
    todo: orderCardsByKeyList(lanes.todo, order.todo),
    doing: orderCardsByKeyList(lanes.doing, order.doing),
    review: orderCardsByKeyList(lanes.review, order.review),
    done: orderCardsByKeyList(lanes.done, order.done),
  };
}

export function boardProjectGroupKey(projectKey: string | null): string {
  return projectKey ?? "__unassigned__";
}

export function reconcileBoardGroupOrder(
  previousGroupKeys: ReadonlyArray<string>,
  nextGroups: ReadonlyArray<BoardProjectGroup>,
): ReadonlyArray<string> {
  if (nextGroups.length === 0) return [];
  const nextKeys = nextGroups.map((group) => boardProjectGroupKey(group.projectKey));
  if (previousGroupKeys.length === 0) return nextKeys;

  const present = new Set(nextKeys);
  const kept: Array<string> = [];
  const keptSet = new Set<string>();
  for (const key of previousGroupKeys) {
    if (present.has(key) && !keptSet.has(key)) {
      kept.push(key);
      keptSet.add(key);
    }
  }
  const newlyEntered = nextKeys.filter((key) => !keptSet.has(key));
  return [...kept, ...newlyEntered];
}

export function applyBoardGroupOrder(
  groups: ReadonlyArray<BoardProjectGroup>,
  groupOrder: ReadonlyArray<string>,
  laneOrder: BoardLaneOrderSnapshot,
): ReadonlyArray<BoardProjectGroup> {
  if (groups.length === 0) return groups;
  const byKey = new Map<string, BoardProjectGroup>();
  for (const group of groups) {
    byKey.set(boardProjectGroupKey(group.projectKey), group);
  }
  const orderedGroups: Array<BoardProjectGroup> = [];
  const used = new Set<string>();
  for (const key of groupOrder) {
    const group = byKey.get(key);
    if (group !== undefined) {
      orderedGroups.push({ ...group, lanes: applyBoardLaneOrder(group.lanes, laneOrder) });
      used.add(key);
    }
  }
  for (const group of groups) {
    const key = boardProjectGroupKey(group.projectKey);
    if (!used.has(key)) {
      orderedGroups.push({ ...group, lanes: applyBoardLaneOrder(group.lanes, laneOrder) });
    }
  }
  return orderedGroups;
}

export interface BotAttentionStatus {
  readonly needsAttentionCount: number;
  readonly hasAttention: boolean;
  readonly isWorking: boolean;
  readonly latestAttentionThreadId: ThreadId | null;
  readonly attentionThreadIds: ReadonlySet<ThreadId>;
}

export interface DeriveBotAttentionInput {
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly botProjectId: ProjectId | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly localLastVisitedAtByKey?: Readonly<Record<string, string | undefined>> | undefined;
}

/**
 * Summarizes whether Bot has unread replies, finished scheduled runs, pending approvals/questions,
 * or active work on the master host so the sidebar Bot button can show an accurate status dot.
 */
export function deriveBotAttentionStatus(input: DeriveBotAttentionInput): BotAttentionStatus {
  if (input.masterEnvironmentId === null) {
    return {
      needsAttentionCount: 0,
      hasAttention: false,
      isWorking: false,
      latestAttentionThreadId: null,
      attentionThreadIds: new Set<ThreadId>(),
    };
  }

  const attentionThreadIds = new Set<ThreadId>();
  let isWorking = false;
  let latestAttentionThreadId: ThreadId | null = null;
  let latestAttentionUpdatedAt = "";

  for (const thread of input.threads) {
    if (thread.environmentId !== input.masterEnvironmentId) continue;
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (
      thread.lineage.relationshipToParent === "subagent" ||
      thread.lineage.sideChat === true ||
      thread.lineage.workflowStep === true
    ) {
      continue;
    }
    const isBotProject =
      (input.botProjectId !== null && thread.projectId === input.botProjectId) ||
      thread.projectId.startsWith(FORK_BOT_PROJECT_ID_PREFIX);
    if (!isBotProject) continue;

    const working = threadRuntimeIsActive(thread.runtime) || thread.remoteWorking === true;
    const backgroundWait =
      (thread.pendingBackgroundTasks?.length ?? 0) > 0 || thread.blockedOnThreadWait === true;
    if (working || backgroundWait) {
      isWorking = true;
    }

    const hasBlocker =
      thread.hasPendingApprovals === true ||
      thread.hasPendingUserInput === true ||
      thread.pendingSubagentRequest != null ||
      isThreadPlanReady(thread, working);

    const effectiveLastVisitedAt = resolveEffectiveLastVisitedAt(
      thread,
      input.localLastVisitedAtByKey,
    );
    const visitSnapshot = {
      latestRun: thread.latestRun,
      lastVisitedAt: effectiveLastVisitedAt,
    };
    const unseenFailure = !working && !backgroundWait && hasUnseenRunFailure(visitSnapshot);
    const unseenCompletion =
      !working && !backgroundWait && !unseenFailure && hasUnseenCompletion(visitSnapshot);

    if (hasBlocker || unseenFailure || unseenCompletion) {
      attentionThreadIds.add(thread.id);
      if (latestAttentionThreadId === null || thread.updatedAt > latestAttentionUpdatedAt) {
        latestAttentionThreadId = thread.id;
        latestAttentionUpdatedAt = thread.updatedAt;
      }
    }
  }

  return {
    needsAttentionCount: attentionThreadIds.size,
    hasAttention: attentionThreadIds.size > 0,
    isWorking,
    latestAttentionThreadId,
    attentionThreadIds,
  };
}
