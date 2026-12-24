import { expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  FORK_PRIMARY_BOT_ID,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ForkBoardTask,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../../state/models.ts";
import {
  applyBoardGroupOrder,
  applyBoardLaneOrder,
  BOARD_UNGROUPED_THREAD_GROUP_ID,
  boardProjectGroupKey,
  boardProjectMemberKey,
  captureBoardLaneOrder,
  countBoardNeedsYou,
  deriveBotAttentionStatus,
  EMPTY_BOARD_LANE_ORDER,
  projectBoard,
  reconcileBoardGroupOrder,
  reconcileBoardLaneOrder,
  sameBoardLaneOrder,
  shortenEnvironmentLabel,
  type BoardEnvironmentInfo,
  type BoardProjectInfo,
} from "./boardProjection.ts";

const envMini = EnvironmentId.make("env-mini");
const envMbp = EnvironmentId.make("env-mbp");
const projA = ProjectId.make("proj-a");
const projBot = ProjectId.make("proj-bot");

const environments: ReadonlyArray<BoardEnvironmentInfo> = [
  { environmentId: envMini, label: "EveMacMini", shortLabel: "Mini", connected: true },
  { environmentId: envMbp, label: "MacBook Pro", shortLabel: "MBP", connected: true },
];

const projects: ReadonlyArray<BoardProjectInfo> = [
  {
    projectKey: "logical:t3-extend",
    label: "t3-extend",
    memberKeys: new Set([
      boardProjectMemberKey(envMini, projA),
      boardProjectMemberKey(envMbp, projA),
    ]),
  },
];

function makeThread(
  overrides: Partial<EnvironmentThreadShell> & {
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
  },
): EnvironmentThreadShell {
  return {
    projectId: projA,
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.3-astra",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feat/demo",
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: overrides.id,
    },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: {
      status: "idle",
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-12-20T10:00:00.000Z",
    },
    latestUserMessageAt: "2026-12-20T10:00:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-12-20T09:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    lastVisitedAt: "2026-12-20T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {} as never,
    ...overrides,
  };
}

function makeTask(
  overrides: Partial<ForkBoardTask> & { readonly id: string; readonly code: string },
): ForkBoardTask {
  return {
    title: "Task",
    description: "Description",
    stage: "doing",
    projectKey: "logical:t3-extend",
    projectLabel: "t3-extend",
    primaryBotId: FORK_PRIMARY_BOT_ID,
    preferredEnvironmentId: envMini,
    priority: "medium",
    rawInput: "",
    confirmedScope: "",
    constraints: "",
    acceptance: [],
    manualNeedsYou: false,
    manualNeedsYouReason: null,
    sortOrder: 100,
    links: [],
    createdAt: "2026-12-20T09:00:00.000Z",
    updatedAt: "2026-12-20T09:00:00.000Z",
    completedAt: null,
    archivedAt: null,
    sourceEnvironmentId: null,
    sourceThreadId: null,
    ...overrides,
  };
}

it("shortens common macOS environment host names cleanly", () => {
  expect(shortenEnvironmentLabel("EveMacMini")).toBe("Mini");
  expect(shortenEnvironmentLabel("MacBook-Pro")).toBe("MBP");
  expect(shortenEnvironmentLabel("MacBook Air")).toBe("MBA");
  expect(shortenEnvironmentLabel("prod-vps")).toBe("prod-vps");
});

it("routes blockers, unseen completions, running work, and legacy idea tasks into Todo/Doing/Review/Done", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const tApproval = ThreadId.make("t-approval");
  const tBg = ThreadId.make("t-bg");
  const tUnseenDone = ThreadId.make("t-unseen-done");
  const tSeenDone = ThreadId.make("t-seen-done");
  const tArchivedTask = ThreadId.make("t-archived-task");
  const tBot = ThreadId.make("t-bot");

  const tasks: ReadonlyArray<ForkBoardTask> = [
    makeTask({
      id: "task-approval",
      code: "TE-1",
      title: "Waiting on approval",
      stage: "doing",
      links: [
        {
          taskId: "task-approval",
          environmentId: envMbp,
          threadId: tApproval,
          role: "primary",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
    }),
    makeTask({
      id: "task-bg",
      code: "TE-2",
      title: "CI waiting in background",
      stage: "doing",
      links: [
        {
          taskId: "task-bg",
          environmentId: envMini,
          threadId: tBg,
          role: "primary",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
    }),
    makeTask({
      id: "task-legacy-idea",
      code: "TE-3",
      title: "Legacy idea task",
      stage: "idea",
    }),
    makeTask({
      id: "task-manual",
      code: "TE-4",
      title: "Manual decision required",
      stage: "todo",
      manualNeedsYou: true,
      manualNeedsYouReason: "Need UX sign-off",
    }),
    makeTask({
      id: "task-archived",
      code: "TE-5",
      title: "Archived task",
      stage: "archived",
      archivedAt: "2026-12-20T10:30:00.000Z",
      links: [
        {
          taskId: "task-archived",
          environmentId: envMini,
          threadId: tArchivedTask,
          role: "primary",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
    }),
  ];

  const threads: ReadonlyArray<EnvironmentThreadShell> = [
    makeThread({
      id: tApproval,
      environmentId: envMbp,
      title: "Approval thread",
      hasPendingApprovals: true,
      updatedAt: "2026-12-20T11:30:00.000Z",
    }),
    makeThread({
      id: tBg,
      environmentId: envMini,
      title: "CI watch thread",
      pendingBackgroundTasks: [
        {
          id: "bg-1",
          kind: "process",
          summary: "Waiting for CI",
          startedAt: "2026-12-20T09:40:00.000Z",
        } as never,
      ],
    }),
    makeThread({
      id: tUnseenDone,
      environmentId: envMbp,
      title: "Completed while away",
      updatedAt: "2026-12-20T11:20:00.000Z",
      lastVisitedAt: "2026-12-20T10:00:00.000Z",
      latestRun: {
        runId: "run-1" as never,
        status: "completed",
        requestedAt: "2026-12-20T11:00:00.000Z",
        startedAt: "2026-12-20T11:00:00.000Z",
        completedAt: "2026-12-20T11:20:00.000Z",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
      } as never,
    }),
    makeThread({
      id: tSeenDone,
      environmentId: envMini,
      title: "Already opened after completion",
      updatedAt: "2026-12-20T11:10:00.000Z",
      lastVisitedAt: "2026-12-20T11:15:00.000Z",
      latestRun: {
        runId: "run-2" as never,
        status: "completed",
        requestedAt: "2026-12-20T11:00:00.000Z",
        startedAt: "2026-12-20T11:00:00.000Z",
        completedAt: "2026-12-20T11:10:00.000Z",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
      } as never,
    }),
    makeThread({
      id: tArchivedTask,
      environmentId: envMini,
      hasPendingUserInput: true,
    }),
    makeThread({
      id: tBot,
      environmentId: envMini,
      projectId: projBot,
      title: "Master Bot coordination",
      hasPendingUserInput: true,
    }),
  ];

  const excludedBotProjects = new Set([boardProjectMemberKey(envMini, projBot)]);
  const result = projectBoard({
    tasks,
    threads,
    environments,
    projects,
    excludedBotProjects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });

  expect(result.lanes.todo.map((c) => c.key)).toEqual(["task-legacy-idea"]);
  expect(result.lanes.doing.map((c) => c.key)).toEqual(["task-bg"]);
  // Review sorted: urgent approval -> manual decision -> unseen completed ordinary thread
  expect(result.lanes.review.map((c) => c.key)).toEqual([
    "task-approval",
    "task-manual",
    `ordinary:${envMbp}:${tUnseenDone}`,
  ]);
  expect(result.lanes.review[2]?.runStatus).toBe("unseen_done");
  expect(result.lanes.done.map((c) => c.key)).toEqual([`ordinary:${envMini}:${tSeenDone}`]);
  expect(result.archived.map((c) => c.key)).toEqual(["task-archived"]);
  expect(result.needsYouCount).toBe(3);

  expect(
    countBoardNeedsYou({
      tasks,
      threads,
      excludedBotProjects,
      includeOrdinaryThreads: true,
    }),
  ).toBe(3);
  expect(
    countBoardNeedsYou({
      tasks,
      threads,
      excludedBotProjects,
      includeOrdinaryThreads: false,
    }),
  ).toBe(2);
});

it("keeps finished formal tasks in Review even after peeking, and stops ping-pong when returned to Doing", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const tTaskRun = ThreadId.make("t-task-run");
  const finishedThread = makeThread({
    id: tTaskRun,
    environmentId: envMini,
    title: "Formal task thread",
    updatedAt: "2026-12-20T10:30:00.000Z",
    // User already opened the thread at 10:35
    lastVisitedAt: "2026-12-20T10:35:00.000Z",
    latestRun: {
      runId: "run-f1" as never,
      status: "completed",
      requestedAt: "2026-12-20T10:00:00.000Z",
      startedAt: "2026-12-20T10:00:00.000Z",
      completedAt: "2026-12-20T10:30:00.000Z",
      providerInstanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.3-astra",
    } as never,
  });

  const taskInReview = makeTask({
    id: "task-formal",
    code: "TE-10",
    stage: "doing",
    updatedAt: "2026-12-20T10:00:00.000Z",
    links: [
      {
        taskId: "task-formal",
        environmentId: envMini,
        threadId: tTaskRun,
        role: "primary",
        createdAt: "2026-12-20T10:00:00.000Z",
      },
    ],
  });

  const awaitingConfirm = projectBoard({
    tasks: [taskInReview],
    threads: [finishedThread],
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(awaitingConfirm.lanes.review.map((c) => c.key)).toEqual(["task-formal"]);
  expect(awaitingConfirm.lanes.review[0]?.runStatus).toBe("ready_for_review");

  // User explicitly returns card to Doing (server bumps task.updatedAt past completedAt).
  const returnedToDoing = projectBoard({
    tasks: [{ ...taskInReview, updatedAt: "2026-12-20T10:40:00.000Z" }],
    threads: [finishedThread],
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(returnedToDoing.lanes.doing.map((c) => c.key)).toEqual(["task-formal"]);
  expect(returnedToDoing.lanes.review).toEqual([]);

  // User clicks Confirm Done -> task moves cleanly to Done.
  const confirmedDone = projectBoard({
    tasks: [
      {
        ...taskInReview,
        stage: "done",
        completedAt: "2026-12-20T10:45:00.000Z",
        updatedAt: "2026-12-20T10:45:00.000Z",
      },
    ],
    threads: [finishedThread],
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(confirmedDone.lanes.done.map((c) => c.key)).toEqual(["task-formal"]);
  expect(confirmedDone.lanes.review).toEqual([]);
});

it("applies 6h / 24h / 3d / 7d done windows to Done lane and preserves older completed tasks in olderDone", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const t2h = ThreadId.make("t-2h");
  const t12h = ThreadId.make("t-12h");
  const t2d = ThreadId.make("t-2d");
  const t5d = ThreadId.make("t-5d");
  const t10d = ThreadId.make("t-10d");

  const makeDoneThread = (id: ThreadId, completedAt: string) =>
    makeThread({
      id,
      environmentId: envMini,
      title: id,
      updatedAt: completedAt,
      lastVisitedAt: completedAt,
      latestRun: {
        runId: `run-${id}` as never,
        status: "completed",
        requestedAt: completedAt,
        startedAt: completedAt,
        completedAt,
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
      } as never,
    });

  const threads = [
    makeDoneThread(t2h, "2026-12-20T10:00:00.000Z"),
    makeDoneThread(t12h, "2026-12-20T00:00:00.000Z"),
    makeDoneThread(t2d, "2026-12-18T12:00:00.000Z"),
    makeDoneThread(t5d, "2026-12-15T12:00:00.000Z"),
    makeDoneThread(t10d, "2026-12-10T12:00:00.000Z"),
  ];

  const tasks: ReadonlyArray<ForkBoardTask> = [
    makeTask({
      id: "done-recent",
      code: "TE-20",
      stage: "done",
      completedAt: "2026-12-20T09:00:00.000Z",
      updatedAt: "2026-12-20T09:00:00.000Z",
    }),
    makeTask({
      id: "done-old",
      code: "TE-21",
      stage: "done",
      completedAt: "2026-12-16T09:00:00.000Z",
      updatedAt: "2026-12-16T09:00:00.000Z",
    }),
  ];

  const runWindow = (doneWindow: "6h" | "24h" | "3d" | "7d") =>
    projectBoard({
      tasks,
      threads,
      environments,
      projects,
      nowMs,
      filters: {
        projectKey: null,
        environmentId: null,
        includeOrdinaryThreads: true,
        doneWindow,
      },
    });

  const win6h = runWindow("6h");
  expect(win6h.lanes.done.map((c) => c.key)).toEqual([`ordinary:${envMini}:${t2h}`, "done-recent"]);
  expect(win6h.olderDone.map((c) => c.key)).toEqual(["done-old"]);

  const win24h = runWindow("24h");
  expect(win24h.lanes.done.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${t2h}`,
    "done-recent",
    `ordinary:${envMini}:${t12h}`,
  ]);

  const win3d = runWindow("3d");
  expect(win3d.lanes.done.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${t2h}`,
    "done-recent",
    `ordinary:${envMini}:${t12h}`,
    `ordinary:${envMini}:${t2d}`,
  ]);

  const win7d = runWindow("7d");
  expect(win7d.lanes.done.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${t2h}`,
    "done-recent",
    `ordinary:${envMini}:${t12h}`,
    `ordinary:${envMini}:${t2d}`,
    "done-old",
    `ordinary:${envMini}:${t5d}`,
  ]);
  expect(win7d.olderDone).toEqual([]);
});

it("uses localLastVisitedAtByKey fallback when server lastVisitedAt is undefined", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const tLegacy = ThreadId.make("t-legacy");
  const baseThread = makeThread({
    id: tLegacy,
    environmentId: envMini,
    title: "Older server thread",
    updatedAt: "2026-12-20T11:30:00.000Z",
    latestRun: {
      runId: "run-legacy" as never,
      status: "completed",
      requestedAt: "2026-12-20T11:00:00.000Z",
      startedAt: "2026-12-20T11:00:00.000Z",
      completedAt: "2026-12-20T11:30:00.000Z",
      providerInstanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.3-astra",
    } as never,
  });
  const { lastVisitedAt: _omitted, ...threadWithoutServerVisit } = baseThread;

  const key = scopedThreadKey({ environmentId: envMini, threadId: tLegacy });
  const unseen = projectBoard({
    tasks: [],
    threads: [threadWithoutServerVisit],
    environments,
    projects,
    localLastVisitedAtByKey: { [key]: "2026-12-20T11:00:00.000Z" },
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(unseen.lanes.review.map((c) => c.key)).toEqual([`ordinary:${envMini}:${tLegacy}`]);

  const seen = projectBoard({
    tasks: [],
    threads: [threadWithoutServerVisit],
    environments,
    projects,
    localLastVisitedAtByKey: { [key]: "2026-12-20T11:35:00.000Z" },
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(seen.lanes.review).toEqual([]);
  expect(seen.lanes.done.map((c) => c.key)).toEqual([`ordinary:${envMini}:${tLegacy}`]);
});

it("keeps active doing cards from jumping when updatedAt overtakes while viewing", () => {
  const t1 = ThreadId.make("t-run-1");
  const t2 = ThreadId.make("t-run-2");
  const t3 = ThreadId.make("t-run-3");

  const initial = projectBoard({
    tasks: [],
    threads: [
      makeThread({
        id: t1,
        environmentId: envMini,
        title: "First runner",
        updatedAt: "2026-12-20T12:00:10.000Z",
        runtime: { status: "running" } as never,
      }),
      makeThread({
        id: t2,
        environmentId: envMini,
        title: "Second runner",
        updatedAt: "2026-12-20T12:00:05.000Z",
        runtime: { status: "running" } as never,
      }),
    ],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });

  const initialOrder = captureBoardLaneOrder(initial.lanes);
  expect(initialOrder.doing).toEqual([`ordinary:${envMini}:${t1}`, `ordinary:${envMini}:${t2}`]);

  // t2 updates its timestamp ahead of t1, and t3 starts running.
  const updated = projectBoard({
    tasks: [],
    threads: [
      makeThread({
        id: t1,
        environmentId: envMini,
        title: "First runner",
        updatedAt: "2026-12-20T12:00:10.000Z",
        runtime: { status: "running" } as never,
      }),
      makeThread({
        id: t2,
        environmentId: envMini,
        title: "Second runner",
        updatedAt: "2026-12-20T12:00:30.000Z",
        runtime: { status: "running" } as never,
      }),
      makeThread({
        id: t3,
        environmentId: envMini,
        title: "Third runner",
        updatedAt: "2026-12-20T12:00:35.000Z",
        runtime: { status: "running" } as never,
      }),
    ],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });

  // Raw projection sorts newest first (t3, t2, t1), whereas stabilized order keeps t1, t2 fixed
  // and appends newly entering t3 at the end so cards under the pointer never shift.
  expect(updated.lanes.doing.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${t3}`,
    `ordinary:${envMini}:${t2}`,
    `ordinary:${envMini}:${t1}`,
  ]);

  const reconciled = reconcileBoardLaneOrder(initialOrder, updated.lanes);
  const stable = applyBoardLaneOrder(updated.lanes, reconciled);
  expect(stable.doing.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${t1}`,
    `ordinary:${envMini}:${t2}`,
    `ordinary:${envMini}:${t3}`,
  ]);
  expect(sameBoardLaneOrder(reconciled, reconcileBoardLaneOrder(reconciled, updated.lanes))).toBe(
    true,
  );

  // Resetting order (e.g. after filter change) adopts fresh projection order again.
  const resetOrder = reconcileBoardLaneOrder(EMPTY_BOARD_LANE_ORDER, updated.lanes);
  expect(resetOrder.doing).toEqual([
    `ordinary:${envMini}:${t3}`,
    `ordinary:${envMini}:${t2}`,
    `ordinary:${envMini}:${t1}`,
  ]);

  // Project group ordering also stays stable across updates.
  const initialGroups = initial.projectGroups.map((g) => boardProjectGroupKey(g.projectKey));
  const reconciledGroups = reconcileBoardGroupOrder(initialGroups, updated.projectGroups);
  const stableGroups = applyBoardGroupOrder(updated.projectGroups, reconciledGroups, reconciled);
  expect(stableGroups[0]?.lanes.doing.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${t1}`,
    `ordinary:${envMini}:${t2}`,
    `ordinary:${envMini}:${t3}`,
  ]);
});

it("prepends newly captured tasks in todo while keeping existing todo items in place", () => {
  const existingTask = makeTask({
    id: "task-old",
    code: "TE-1",
    title: "Existing todo",
    stage: "todo",
    sortOrder: 100,
    updatedAt: "2026-12-20T10:00:00.000Z",
  });
  const secondTask = makeTask({
    id: "task-mid",
    code: "TE-2",
    title: "Second todo",
    stage: "todo",
    sortOrder: 200,
    updatedAt: "2026-12-20T10:05:00.000Z",
  });
  const initial = projectBoard({
    tasks: [existingTask, secondTask],
    threads: [],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: false,
      doneWindow: "24h",
    },
  });
  const initialOrder = captureBoardLaneOrder(initial.lanes);
  expect(initialOrder.todo).toEqual(["task-old", "task-mid"]);

  const capturedTask = makeTask({
    id: "task-new",
    code: "TE-3",
    title: "Just captured",
    stage: "todo",
    sortOrder: 300,
    updatedAt: "2026-12-20T12:00:00.000Z",
  });
  const next = projectBoard({
    tasks: [existingTask, secondTask, capturedTask],
    threads: [],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: false,
      doneWindow: "24h",
    },
  });
  const reconciled = reconcileBoardLaneOrder(initialOrder, next.lanes);
  expect(reconciled.todo).toEqual(["task-new", "task-old", "task-mid"]);
});

it("derives Bot yellow attention dot for unread replies, scheduled runs, approvals, and working state", () => {
  const botProj = ProjectId.make("project:fork-bot:master");
  const tBotDone = ThreadId.make("t-bot-done");
  const tBotWorking = ThreadId.make("t-bot-working");
  const tNormal = ThreadId.make("t-normal");

  const attention = deriveBotAttentionStatus({
    masterEnvironmentId: envMini,
    botProjectId: botProj,
    threads: [
      makeThread({
        id: tNormal,
        environmentId: envMini,
        projectId: projA,
        title: "Normal repo thread",
        hasPendingApprovals: true,
      }),
      makeThread({
        id: tBotDone,
        environmentId: envMini,
        projectId: botProj,
        title: "Morning brief",
        updatedAt: "2026-12-20T09:05:00.000Z",
        lastVisitedAt: "2026-12-20T08:00:00.000Z",
        latestRun: {
          runId: "run-bot-1" as never,
          status: "completed",
          requestedAt: "2026-12-20T09:00:00.000Z",
          startedAt: "2026-12-20T09:00:00.000Z",
          completedAt: "2026-12-20T09:05:00.000Z",
          providerInstanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
        } as never,
      }),
    ],
  });

  expect(attention.hasAttention).toBe(true);
  expect(attention.needsAttentionCount).toBe(1);
  expect(attention.latestAttentionThreadId).toBe(tBotDone);
  expect(attention.attentionThreadIds.has(tBotDone)).toBe(true);
  expect(attention.isWorking).toBe(false);

  // Marking the Bot thread visited clears the yellow dot.
  const key = scopedThreadKey({ environmentId: envMini, threadId: tBotDone });
  const cleared = deriveBotAttentionStatus({
    masterEnvironmentId: envMini,
    botProjectId: botProj,
    localLastVisitedAtByKey: { [key]: "2026-12-20T09:06:00.000Z" },
    threads: [
      makeThread({
        id: tBotDone,
        environmentId: envMini,
        projectId: botProj,
        title: "Morning brief",
        updatedAt: "2026-12-20T09:05:00.000Z",
        lastVisitedAt: "2026-12-20T08:00:00.000Z",
        latestRun: {
          runId: "run-bot-1" as never,
          status: "completed",
          requestedAt: "2026-12-20T09:00:00.000Z",
          startedAt: "2026-12-20T09:00:00.000Z",
          completedAt: "2026-12-20T09:05:00.000Z",
          providerInstanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
        } as never,
      }),
      makeThread({
        id: tBotWorking,
        environmentId: envMini,
        projectId: botProj,
        title: "Active patrol",
        updatedAt: "2026-12-20T09:07:00.000Z",
        runtime: { status: "running" } as never,
      }),
    ],
  });

  expect(cleared.hasAttention).toBe(false);
  expect(cleared.needsAttentionCount).toBe(0);
  expect(cleared.isWorking).toBe(true);
});

it("passes enrichmentStatuses onto active task cards while leaving archived and ordinary cards null", () => {
  const pendingTask = makeTask({
    id: "task-pending",
    code: "TE-30",
    title: "Pending enrichment",
    stage: "todo",
  });
  const failedTask = makeTask({
    id: "task-failed",
    code: "TE-31",
    title: "Failed enrichment",
    stage: "todo",
  });
  const archivedTask = makeTask({
    id: "task-archived-enrich",
    code: "TE-32",
    title: "Archived enrichment",
    stage: "archived",
    archivedAt: "2026-12-20T10:30:00.000Z",
  });
  const ordinary = makeThread({
    id: ThreadId.make("t-ordinary-enrich"),
    environmentId: envMini,
    title: "Ordinary chat",
    runtime: { status: "running" } as never,
  });

  const projected = projectBoard({
    tasks: [pendingTask, failedTask, archivedTask],
    enrichmentStatuses: [
      {
        taskId: pendingTask.id,
        state: "pending",
        error: null,
        updatedAt: "2026-12-20T11:00:00.000Z",
      },
      {
        taskId: failedTask.id,
        state: "failed",
        error: "Codex CLI unavailable",
        updatedAt: "2026-12-20T11:01:00.000Z",
      },
      {
        taskId: archivedTask.id,
        state: "failed",
        error: "Stale error",
        updatedAt: "2026-12-20T11:02:00.000Z",
      },
    ],
    threads: [ordinary],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });

  const pendingCard = projected.lanes.todo.find((card) => card.key === pendingTask.id);
  const failedCard = projected.lanes.todo.find((card) => card.key === failedTask.id);
  expect(pendingCard?.enrichmentStatus).toEqual({
    taskId: pendingTask.id,
    state: "pending",
    error: null,
    updatedAt: "2026-12-20T11:00:00.000Z",
  });
  expect(failedCard?.enrichmentStatus).toEqual({
    taskId: failedTask.id,
    state: "failed",
    error: "Codex CLI unavailable",
    updatedAt: "2026-12-20T11:01:00.000Z",
  });
  expect(projected.archived[0]?.enrichmentStatus).toBeNull();
  expect(projected.lanes.doing[0]?.enrichmentStatus).toBeNull();
});

it("projects taskKind and attachmentCount and matches Chinese/English kind keywords in search", () => {
  const bugTask = makeTask({
    id: "task-bug",
    code: "TE-40",
    title: "登录白屏问题",
    stage: "todo",
    taskKind: "bug",
    attachments: [
      {
        type: "image",
        id: "board-task-1-00000000-0000-4000-8000-000000000001" as never,
        name: "crash.png",
        mimeType: "image/png",
        sizeBytes: 128,
      },
      {
        type: "image",
        id: "board-task-1-00000000-0000-4000-8000-000000000002" as never,
        name: "logs.png",
        mimeType: "image/png",
        sizeBytes: 256,
      },
    ],
  });
  const featureTask = makeTask({
    id: "task-feat",
    code: "TE-41",
    title: "看板支持导出",
    stage: "todo",
    taskKind: "feature",
  });

  const all = projectBoard({
    tasks: [bugTask, featureTask],
    threads: [],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: false,
      doneWindow: "24h",
    },
  });
  const bugCard = all.lanes.todo.find((card) => card.key === bugTask.id);
  const featCard = all.lanes.todo.find((card) => card.key === featureTask.id);
  expect(bugCard?.taskKind).toBe("bug");
  expect(bugCard?.attachmentCount).toBe(2);
  expect(featCard?.taskKind).toBe("feature");
  expect(featCard?.attachmentCount).toBe(0);

  const byZhBug = projectBoard({
    tasks: [bugTask, featureTask],
    threads: [],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: false,
      doneWindow: "24h",
      query: "缺陷",
    },
  });
  expect(byZhBug.lanes.todo.map((card) => card.key)).toEqual([bugTask.id]);

  const byEnFeature = projectBoard({
    tasks: [bugTask, featureTask],
    threads: [],
    environments,
    projects,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: false,
      doneWindow: "24h",
      query: "feature",
    },
  });
  expect(byEnFeature.lanes.todo.map((card) => card.key)).toEqual([featureTask.id]);
});

it("filters board tasks and ordinary threads by thread group, preserves sibling group options, and supports ungrouped filtering", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const groupRelease = {
    id: "grp-release",
    name: "Release Prep",
    icon: { kind: "emoji" as const, emoji: "🚀" },
  };
  const groupReleaseNoIcon = {
    id: "grp-release",
    name: "Release Prep",
  };
  const groupPerf = {
    id: "grp-perf",
    name: "Perf Audit",
  };

  const tReleaseLinked = ThreadId.make("t-release-linked");
  const tReleaseOrdinary = ThreadId.make("t-release-ordinary");
  const tPerfOrdinary = ThreadId.make("t-perf-ordinary");
  const tUngroupedOrdinary = ThreadId.make("t-ungrouped-ordinary");

  const threads: ReadonlyArray<EnvironmentThreadShell> = [
    makeThread({
      id: tReleaseLinked,
      environmentId: envMini,
      title: "Release checklist",
      group: groupReleaseNoIcon,
      runtime: { status: "running" } as never,
    }),
    makeThread({
      id: tReleaseOrdinary,
      environmentId: envMbp,
      title: "Draft release notes",
      group: groupRelease,
      hasPendingApprovals: true,
    }),
    makeThread({
      id: tPerfOrdinary,
      environmentId: envMini,
      title: "Profile web startup",
      group: groupPerf,
      runtime: { status: "running" } as never,
    }),
    makeThread({
      id: tUngroupedOrdinary,
      environmentId: envMini,
      title: "Random ad-hoc chat",
      runtime: { status: "running" } as never,
    }),
  ];

  const tasks: ReadonlyArray<ForkBoardTask> = [
    makeTask({
      id: "task-release-linked",
      code: "BD-10",
      title: "Verify release artifacts",
      stage: "doing",
      links: [
        {
          taskId: "task-release-linked",
          environmentId: envMini,
          threadId: tReleaseLinked,
          role: "primary",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
    }),
    makeTask({
      id: "task-release-extracted",
      code: "BD-11",
      title: "Follow-up extracted from release chat",
      stage: "todo",
      sourceEnvironmentId: envMbp,
      sourceThreadId: tReleaseOrdinary,
    }),
    makeTask({
      id: "task-ungrouped-todo",
      code: "BD-12",
      title: "Standalone todo",
      stage: "todo",
    }),
    makeTask({
      id: "task-release-archived",
      code: "BD-13",
      title: "Archived release task",
      stage: "archived",
      archivedAt: "2026-12-20T10:30:00.000Z",
      links: [
        {
          taskId: "task-release-archived",
          environmentId: envMini,
          threadId: tReleaseLinked,
          role: "primary",
          createdAt: "2026-12-20T09:30:00.000Z",
        },
      ],
    }),
  ];

  const filteredRelease = projectBoard({
    tasks,
    threads,
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      threadGroupId: groupRelease.id,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });

  expect(filteredRelease.lanes.todo.map((c) => c.key)).toEqual(["task-release-extracted"]);
  expect(filteredRelease.lanes.doing.map((c) => c.key)).toEqual(["task-release-linked"]);
  expect(filteredRelease.lanes.review.map((c) => c.key)).toEqual([
    `ordinary:${envMbp}:${tReleaseOrdinary}`,
  ]);
  expect(filteredRelease.lanes.done).toEqual([]);
  expect(filteredRelease.archived.map((c) => c.key)).toEqual(["task-release-archived"]);
  expect(filteredRelease.totalActiveCount).toBe(3);
  expect(filteredRelease.needsYouCount).toBe(1);
  // Canonical icon is inherited even on members that lacked one.
  expect(filteredRelease.lanes.doing[0]?.threadGroups).toEqual([groupRelease]);
  // Sibling groups remain listed in picker options while a specific group is active.
  expect(filteredRelease.threadGroupOptions).toEqual([
    { id: groupRelease.id, name: groupRelease.name, icon: groupRelease.icon, count: 3 },
    { id: groupPerf.id, name: groupPerf.name, count: 1 },
  ]);

  const filteredPerf = projectBoard({
    tasks,
    threads,
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      threadGroupId: groupPerf.id,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(filteredPerf.lanes.todo).toEqual([]);
  expect(filteredPerf.lanes.doing.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${tPerfOrdinary}`,
  ]);
  expect(filteredPerf.lanes.review).toEqual([]);
  expect(filteredPerf.archived).toEqual([]);

  const filteredUngrouped = projectBoard({
    tasks,
    threads,
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      threadGroupId: BOARD_UNGROUPED_THREAD_GROUP_ID,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
    },
  });
  expect(filteredUngrouped.lanes.todo.map((c) => c.key)).toEqual(["task-ungrouped-todo"]);
  expect(filteredUngrouped.lanes.doing.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${tUngroupedOrdinary}`,
  ]);
  expect(filteredUngrouped.lanes.review).toEqual([]);

  const byGroupNameQuery = projectBoard({
    tasks,
    threads,
    environments,
    projects,
    nowMs,
    filters: {
      projectKey: null,
      environmentId: null,
      includeOrdinaryThreads: true,
      doneWindow: "24h",
      query: "perf audit",
    },
  });
  expect(byGroupNameQuery.lanes.doing.map((c) => c.key)).toEqual([
    `ordinary:${envMini}:${tPerfOrdinary}`,
  ]);
});
