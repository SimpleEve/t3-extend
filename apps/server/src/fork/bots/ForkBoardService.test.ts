import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  EnvironmentId,
  FORK_PRIMARY_BOT_ID,
  inferForkBoardTaskKind,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  TextGenerationError,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
} from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { advertisedJsonSchema } from "../../mcp/advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolExposure from "../../mcp/McpToolExposure.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ForkBoardHandlers from "../../mcp/toolkits/forkBoard/handlers.ts";
import { ForkBoardToolkit } from "../../mcp/toolkits/forkBoard/tools.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import * as ForkBoardIntakeService from "./ForkBoardIntakeService.ts";
import * as ForkBoardService from "./ForkBoardService.ts";
import * as ForkBotService from "./ForkBotService.ts";
import {
  buildThreadExtractPrompt,
  isCandidateDuplicateOfTask,
  matchKnownProjectFromText,
} from "./forkBoardIntakeLogic.ts";
import { deriveProjectCodePrefix } from "./schema.ts";

const makeBoardLayer = () =>
  ForkBoardService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3x-fork-board-test-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

it("derives readable two-character task code prefixes", () => {
  expect(deriveProjectCodePrefix("t3-extend", null)).toBe("TE");
  expect(deriveProjectCodePrefix("mira", null)).toBe("MI");
  expect(deriveProjectCodePrefix("x", null)).toBe("XX");
  expect(deriveProjectCodePrefix("中文项目", null)).toBe("BD");
  expect(deriveProjectCodePrefix(null, null)).toBe("BD");
});

it("advertises valid JSON schemas for every ForkBoard MCP tool", () => {
  for (const tool of Object.values(ForkBoardToolkit.tools)) {
    const schema = advertisedJsonSchema(tool);
    expect(schema, tool.name).toMatchObject({ type: "object" });
  }
});

it.effect(
  "persists tasks, allocates monotonic codes, links multi-env threads, and streams updates",
  () =>
    Effect.gen(function* () {
      const board = yield* ForkBoardService.ForkBoardService;

      const initial = yield* board.snapshot;
      expect(initial.tasks).toEqual([]);
      expect(initial.bots.map((bot) => bot.id)).toEqual([FORK_PRIMARY_BOT_ID]);

      const updatesFiber = yield* board.subscribe.pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );

      const first = yield* board.createTask({
        title: "重构推送队列",
        description: "统一离线重试与节流策略",
        stage: "idea",
        projectKey: "proj:t3-extend",
        projectLabel: "t3-extend",
        priority: "high",
        rawInput: "推送有时候会重复发，需要治理一下",
        confirmedScope: "仅重构服务端重试队列",
        constraints: "不能破坏已有 APNs 通道",
        acceptance: [
          { id: "ac-1", text: "离线恢复后不重复推送", done: false },
          { id: "ac-2", text: "单测全绿", done: true },
        ],
      });
      expect(first.code).toBe("TE-1");
      expect(first.stage).toBe("todo");
      expect(first.completedAt).toBeNull();
      expect(first.priority).toBe("high");
      expect(first.acceptance).toHaveLength(2);

      const second = yield* board.createTask({
        title: "补齐看板筛选",
        projectKey: "proj:t3-extend",
        projectLabel: "t3-extend",
        stage: "todo",
      });
      expect(second.code).toBe("TE-2");

      const moved = yield* board.moveStage({ taskId: first.id, stage: "doing" });
      expect(moved.stage).toBe("doing");
      expect(moved.completedAt).toBeNull();

      const doneTask = yield* board.moveStage({ taskId: first.id, stage: "done" });
      expect(doneTask.stage).toBe("done");
      expect(doneTask.completedAt).not.toBeNull();

      const reopened = yield* board.moveStage({ taskId: first.id, stage: "doing" });
      expect(reopened.stage).toBe("doing");
      expect(reopened.completedAt).toBeNull();

      const envMini = EnvironmentId.make("env-mini");
      const envMbp = EnvironmentId.make("env-mbp");
      const t1 = ThreadId.make("thread-1");
      const t2 = ThreadId.make("thread-2");

      yield* board.linkThread({
        taskId: first.id,
        environmentId: envMini,
        threadId: t1,
        role: "primary",
      });
      const linked = yield* board.linkThread({
        taskId: first.id,
        environmentId: envMbp,
        threadId: t2,
        role: "subtask",
      });
      expect(linked.links).toHaveLength(2);
      expect(linked.links.map((link) => `${link.environmentId}:${link.threadId}`)).toEqual([
        "env-mini:thread-1",
        "env-mbp:thread-2",
      ]);

      const flagged = yield* board.setManualNeedsYou({
        taskId: first.id,
        manualNeedsYou: true,
        reason: "等待确认最终交互方案",
      });
      expect(flagged.manualNeedsYou).toBe(true);
      expect(flagged.manualNeedsYouReason).toBe("等待确认最终交互方案");

      const clearedFlag = yield* board.updateTask({
        taskId: first.id,
        manualNeedsYou: false,
      });
      expect(clearedFlag.manualNeedsYou).toBe(false);
      expect(clearedFlag.manualNeedsYouReason).toBeNull();

      const archived = yield* board.archiveTask(first.id);
      expect(archived.stage).toBe("archived");
      expect(archived.archivedAt).not.toBeNull();
      expect(archived.manualNeedsYou).toBe(false);

      const activeList = yield* board.listTasks();
      expect(activeList.map((task) => task.id)).toEqual([second.id]);

      const restored = yield* board.restoreTask({ taskId: first.id });
      expect(restored.stage).toBe("todo");
      expect(restored.archivedAt).toBeNull();

      const promoted1 = yield* board.promoteThread({
        environmentId: envMbp,
        threadId: ThreadId.make("thread-ordinary"),
        title: "普通对话转任务",
        projectLabel: "mira",
      });
      const promoted2 = yield* board.promoteThread({
        environmentId: envMbp,
        threadId: ThreadId.make("thread-ordinary"),
        title: "重复转正应幂等",
        projectLabel: "mira",
      });
      expect(promoted1.code).toBe("MI-1");
      expect(promoted1.sourceEnvironmentId).toBe(envMbp);
      expect(promoted1.sourceThreadId).toBe(ThreadId.make("thread-ordinary"));
      expect(promoted2.id).toBe(promoted1.id);
      expect(promoted1.links).toHaveLength(1);

      yield* board.archiveTask(promoted1.id);
      const archivedManualExit = yield* Effect.exit(
        board.setManualNeedsYou({ taskId: promoted1.id, manualNeedsYou: true }),
      );
      expect(Exit.isFailure(archivedManualExit)).toBe(true);

      const repromoted = yield* board.promoteThread({
        environmentId: envMbp,
        threadId: ThreadId.make("thread-ordinary"),
        title: "已归档任务再次转正应恢复",
        projectLabel: "mira",
      });
      expect(repromoted.id).toBe(promoted1.id);
      expect(repromoted.stage).toBe("doing");
      expect(repromoted.archivedAt).toBeNull();

      const unlinked = yield* board.unlinkThread({
        taskId: first.id,
        environmentId: envMbp,
        threadId: t2,
      });
      expect(unlinked.links).toHaveLength(1);

      yield* board.deleteTask(second.id);
      const remaining = yield* board.listTasks({ includeArchived: true });
      expect(remaining.map((task) => task.id).toSorted()).toEqual(
        [first.id, promoted1.id].toSorted(),
      );

      const streamSnapshots = yield* Fiber.join(updatesFiber);
      expect(streamSnapshots.length).toBe(3);
    }).pipe(Effect.provide(makeBoardLayer())),
);

it.effect(
  "keeps getState read-only, isolates copied-DB baseDir workspaces, and clamps runtimeMode",
  () =>
    Effect.gen(function* () {
      const hostModel = { instanceId: ProviderInstanceId.make("codex"), model: "host-model" };
      const botModel = { ...hostModel, model: "bot-model" };
      const topicModel = { ...hostModel, model: "topic-model" };
      const launchedInputs: Array<{
        readonly modelSelection: ModelSelection;
        readonly projectId: string;
        readonly title: string;
        readonly runtimeMode: string;
        readonly generateTitle: boolean | undefined;
      }> = [];
      const createdProjects: Array<{ readonly id: string; readonly workspaceRoot: string }> = [];
      const updatedProjects: Array<{
        readonly projectId: string;
        readonly workspaceRoot?: string;
        readonly title?: string;
      }> = [];
      const fixedTime = "2026-12-19T10:00:00.000Z";
      let storedProject: {
        readonly id: ProjectId;
        readonly title: string;
        readonly workspaceRoot: string;
      } | null = null;

      const stubProjects = {
        getById: (projectId: ProjectId) =>
          Effect.sync(() =>
            storedProject !== null && storedProject.id === projectId
              ? Option.some({
                  ...storedProject,
                  defaultModelSelection: null,
                  scripts: [],
                  trackedFolders: [],
                  createdAt: fixedTime,
                  updatedAt: fixedTime,
                  deletedAt: null,
                })
              : Option.none(),
          ),
        getByWorkspaceRoot: (workspaceRoot: string) =>
          Effect.sync(() =>
            storedProject !== null && storedProject.workspaceRoot === workspaceRoot
              ? Option.some({
                  ...storedProject,
                  defaultModelSelection: null,
                  scripts: [],
                  trackedFolders: [],
                  createdAt: fixedTime,
                  updatedAt: fixedTime,
                  deletedAt: null,
                })
              : Option.none(),
          ),
        update: (input: {
          readonly projectId: ProjectId;
          readonly workspaceRoot?: string;
          readonly title?: string;
        }) =>
          Effect.sync(() => {
            updatedProjects.push({
              projectId: input.projectId,
              ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
              ...(input.title === undefined ? {} : { title: input.title }),
            });
            if (storedProject !== null && storedProject.id === input.projectId) {
              storedProject = {
                id: storedProject.id,
                title: input.title ?? storedProject.title,
                workspaceRoot: input.workspaceRoot ?? storedProject.workspaceRoot,
              };
            }
            return {
              id: input.projectId,
              title: storedProject?.title ?? "",
              workspaceRoot: storedProject?.workspaceRoot ?? "",
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [],
              createdAt: fixedTime,
              updatedAt: fixedTime,
              deletedAt: null,
            };
          }),
        bootstrap: (input: {
          readonly projectId: ProjectId;
          readonly title: string;
          readonly workspaceRoot: string;
        }) =>
          Effect.sync(() => {
            createdProjects.push({ id: input.projectId, workspaceRoot: input.workspaceRoot });
            storedProject = {
              id: input.projectId,
              title: input.title,
              workspaceRoot: input.workspaceRoot,
            };
            return {
              created: true,
              project: {
                id: input.projectId,
                title: input.title,
                workspaceRoot: input.workspaceRoot,
                defaultModelSelection: null,
                scripts: [],
                trackedFolders: [],
                createdAt: fixedTime,
                updatedAt: fixedTime,
                deletedAt: null,
              },
            };
          }),
      } as unknown as ProjectService["Service"];

      const stubLaunches = {
        launch: (input: {
          readonly modelSelection: ModelSelection;
          readonly projectId: string;
          readonly title: string;
          readonly runtimeMode: string;
          readonly generateTitle?: boolean;
          readonly threadId?: ThreadId;
        }) =>
          Effect.sync(() => {
            launchedInputs.push({
              modelSelection: input.modelSelection,
              projectId: input.projectId,
              title: input.title,
              runtimeMode: input.runtimeMode,
              generateTitle: input.generateTitle,
            });
            return {
              threadId: input.threadId ?? ThreadId.make("thread:bot:test"),
              projection: {},
              resumed: false,
            };
          }),
      } as unknown as ThreadLaunchService["Service"];

      const stubOrchestrator = {
        getShellSnapshot: () => Effect.succeed({ snapshotSequence: 1, threads: [] }),
        getThreadShell: () => Effect.succeed(null),
      } as unknown as OrchestratorV2["Service"];

      const stubProviders = {
        getProviders: Effect.succeed([
          {
            instanceId: ProviderInstanceId.make("codex"),
            driverKind: "codex",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models: [topicModel, botModel, hostModel].map(({ model }) => ({
              slug: model,
              name: model,
            })),
            supportedRuntimeModes: [
              "approval-required",
              "auto-accept-edits",
              "auto",
              "full-access",
            ],
          },
        ]),
      } as unknown as ProviderRegistry["Service"];

      const stubSettings = {
        getSettings: Effect.succeed({
          defaultModelSelection: hostModel,
          defaultRuntimeMode: "full-access",
        }),
        managedPolicy: {
          organization: "Acme Corp",
          limits: { maxRuntimeMode: "auto-accept-edits" },
        },
      } as unknown as ServerSettingsService["Service"];

      const deps = Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3x-fork-bot-test-" }),
        Layer.succeed(ProjectService, stubProjects),
        Layer.succeed(ThreadLaunchService, stubLaunches),
        Layer.succeed(OrchestratorV2, stubOrchestrator),
        Layer.succeed(ProviderRegistry, stubProviders),
        Layer.succeed(ServerSettingsService, stubSettings),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const botLayer = ForkBotService.layer.pipe(
        Layer.provideMerge(ForkBoardService.layer),
        Layer.provideMerge(deps),
      );

      yield* Effect.gen(function* () {
        const botService = yield* ForkBotService.ForkBotService;
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig;

        const expectedWorkspace = path.resolve(config.baseDir, "bots", "primary");
        const staleLiveWorkspace = "/stale-live-install/.t3extend/bots/primary";

        // Simulate a dev worktree DB copied from a live install with stale workspace_path + project binding.
        storedProject = {
          id: ProjectId.make("project:fork-bot:primary"),
          title: "主 Bot",
          workspaceRoot: staleLiveWorkspace,
        };
        yield* sql`
          UPDATE fork_bots
          SET workspace_path = ${staleLiveWorkspace},
              project_id = ${"project:fork-bot:primary"}
          WHERE id = ${FORK_PRIMARY_BOT_ID}
        `;

        // getState must remain strictly read-only and never bind to staleLiveWorkspace.
        const readOnlyState = yield* botService.getState();
        expect(readOnlyState.bot.id).toBe(FORK_PRIMARY_BOT_ID);
        expect(readOnlyState.bot.workspacePath).toBe(expectedWorkspace);
        expect(readOnlyState.bot.projectId).toBeNull();
        expect(createdProjects).toHaveLength(0);
        expect(updatedProjects).toHaveLength(0);
        expect(yield* fs.exists(path.join(expectedWorkspace, "AGENTS.md"))).toBe(false);

        // Write path relocates project workspaceRoot under current baseDir and writes AGENTS.md there.
        const updated = yield* botService.updateProfile({
          modelSelection: botModel,
          name: "总控助手",
          systemPrompt: "# Custom Bot Rules\nNever touch business repositories directly.",
        });
        expect(updated.bot.name).toBe("总控助手");
        expect(updated.bot.workspacePath).toBe(expectedWorkspace);
        expect(updated.bot.projectId).toBe("project:fork-bot:primary");
        expect(updatedProjects).toEqual([
          {
            projectId: "project:fork-bot:primary",
            workspaceRoot: expectedWorkspace,
            title: "总控助手",
          },
        ]);
        const updatedPrompt = yield* fs.readFileString(path.join(expectedWorkspace, "AGENTS.md"));
        expect(updatedPrompt).toContain("Never touch business repositories directly.");

        // newTopic clamps runtimeMode to managedPolicy ceiling instead of hardcoding full-access.
        const topicState = yield* botService.newTopic({
          title: "规划本周看板需求",
        });
        expect(launchedInputs).toEqual([
          {
            modelSelection: botModel,
            projectId: "project:fork-bot:primary",
            title: "规划本周看板需求",
            runtimeMode: "auto-accept-edits",
            generateTitle: false,
          },
        ]);
        expect(topicState.bot.projectId).toBe("project:fork-bot:primary");
        expect(topicState.bot.activeThreadId).not.toBeNull();
        expect(topicState.recentThreadIds[0]).toBe(topicState.bot.activeThreadId);

        // Sending from draft mode seeds the title from the first line and enables AI title generation.
        const draftLaunch = yield* botService.newTopic({
          modelSelection: topicModel,
          initialMessage: "帮我看看本周看板里有哪些卡住的任务\n顺便总结一下",
        });
        expect(launchedInputs.at(-1)).toEqual({
          modelSelection: topicModel,
          projectId: "project:fork-bot:primary",
          title: "帮我看看本周看板里有哪些卡住的任务",
          runtimeMode: "auto-accept-edits",
          generateTitle: true,
        });
        expect(draftLaunch.bot.activeThreadId).not.toBe(topicState.bot.activeThreadId);
        expect(draftLaunch.bot.modelSelection).toEqual(botModel);
        yield* botService.updateProfile({ modelSelection: null });
        yield* botService.newTopic();
        expect(launchedInputs.at(-1)?.modelSelection).toEqual(hostModel);
        expect(ForkBotService.deriveBotTopicFallbackTitle({})).toBe("New topic");
      }).pipe(Effect.provide(botLayer));
    }),
);

it.effect(
  "enforces orchestration capability and fenced-link isolation on ForkBoard MCP tools",
  () =>
    Effect.gen(function* () {
      const stubThreads = {
        getThreadShell: () => Effect.succeed(null),
      } as unknown as ThreadManagementService["Service"];

      const baseLayer = Layer.mergeAll(
        makeBoardLayer(),
        Layer.succeed(ThreadManagementService, stubThreads),
      );
      const toolkitLayer = McpToolAccess.HandlersLayer.layer(ForkBoardHandlers.layer).pipe(
        Layer.provideMerge(baseLayer),
      );

      const envId = EnvironmentId.make("env-mini");

      yield* Effect.gen(function* () {
        const toolkit = yield* ForkBoardToolkit;
        const callTool = <Name extends keyof typeof ForkBoardToolkit.tools>(
          name: Name,
          params: Parameters<typeof toolkit.handle<Name>>[1],
          scope: McpInvocationContext.McpInvocationScope,
        ) =>
          toolkit.handle(name, params).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((items) => items.at(-1)!),
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          );

        // 1. t3_board_list must reject callers lacking orchestration capability.
        const unauthScope: McpInvocationContext.McpInvocationScope = {
          environmentId: envId,
          issuedAt: 0,
          requestNamespace: "test",
          thread: undefined,
          client: undefined,
          capabilities: new Set(),
        };
        const deniedList = yield* callTool("t3_board_list", {}, unauthScope);
        expect(deniedList.isFailure).toBe(true);
        expect(deniedList.result).toMatchObject({ code: "capability_denied" });

        // 2. Fenced linked caller (access below full-access) must be denied writes.
        const fencedLinkedScope: McpInvocationContext.McpInvocationScope = {
          environmentId: envId,
          issuedAt: 0,
          requestNamespace: "test",
          thread: undefined,
          capabilities: new Set(["orchestration"]),
          client: {
            sessionId: "sess:fenced",
            label: "Remote Fenced",
            access: "auto",
            linked: true,
          },
        };
        const deniedWrite = yield* callTool(
          "t3_board_create_task",
          { title: "Should fail on fenced link" },
          fencedLinkedScope,
        );
        expect(deniedWrite.isFailure).toBe(true);
        expect(deniedWrite.result).toMatchObject({ code: "capability_denied" });

        // 3. Full-access linked caller is allowed to create and list tasks.
        const fullAccessLinkedScope: McpInvocationContext.McpInvocationScope = {
          environmentId: envId,
          issuedAt: 0,
          requestNamespace: "test",
          thread: undefined,
          capabilities: new Set(["orchestration"]),
          client: {
            sessionId: "sess:full",
            label: "Master Bot Host",
            access: "full-access",
            linked: true,
          },
        };
        const created = yield* callTool(
          "t3_board_create_task",
          { title: "Allowed on full-access link" },
          fullAccessLinkedScope,
        );
        expect(created.isFailure).toBe(false);
        expect(created.result).toMatchObject({
          task: { title: "Allowed on full-access link" },
        });

        const listed = yield* callTool("t3_board_list", {}, fullAccessLinkedScope);
        expect(listed.isFailure).toBe(false);
        expect(listed.result).toMatchObject({
          tasks: [expect.objectContaining({ title: "Allowed on full-access link" })],
        });

        // 4. Linked sender thread auto-fills sourceEnvironmentId / sourceThreadId when omitted.
        const remoteSenderEnv = EnvironmentId.make("env-remote-laptop");
        const remoteSenderThread = ThreadId.make("thread-remote-chat");
        const fromLinkedThreadScope: McpInvocationContext.McpInvocationScope = {
          environmentId: envId,
          issuedAt: 0,
          requestNamespace: "test",
          thread: undefined,
          capabilities: new Set(["orchestration"]),
          client: {
            sessionId: "sess:full",
            label: "Master Bot Host",
            access: "full-access",
            linked: true,
            senderThread: {
              environmentId: remoteSenderEnv,
              threadId: remoteSenderThread,
              title: "AIforHere chat",
            },
          },
        };
        const createdWithSource = yield* callTool(
          "t3_board_create_task",
          { title: "Auto-linked from ordinary chat" },
          fromLinkedThreadScope,
        );
        expect(createdWithSource.isFailure).toBe(false);
        expect(createdWithSource.result).toMatchObject({
          task: {
            title: "Auto-linked from ordinary chat",
            sourceEnvironmentId: remoteSenderEnv,
            sourceThreadId: remoteSenderThread,
          },
        });

        // 5. tool_search discovers t3_board_* for both English and Chinese board/todo queries.
        const exposure = McpToolExposure.make(
          () =>
            Object.values(ForkBoardToolkit.tools).map((tool) => ({
              name: tool.name,
              description: tool.description ?? "",
              inputSchema: {},
            })),
          () => Effect.void,
        );
        for (const query of ["看板 待办", "任务卡", "kanban todo", "t3_board"]) {
          const hits = yield* exposure.search("sess-search", query, { mode: "deferred-proxy" });
          expect(hits.some((tool) => tool.name === "t3_board_create_task")).toBe(true);
        }
      }).pipe(Effect.provide(toolkitLayer));
    }),
);

it("deduplicates already-tracked task cards without false positives across projects or distinct follow-ups", () => {
  const envId = EnvironmentId.make("env-local");
  const threadId = ThreadId.make("thread-remote-ssh");
  const te1 = {
    code: "TE-1",
    title: "远程 Cursor 内置 SSH 隧道支持 Windows 远端宿主",
    stage: "todo",
    projectKey: "proj-t3-extend",
    projectLabel: "t3-extend",
    sourceEnvironmentId: envId,
    sourceThreadId: threadId,
  };

  expect(
    isCandidateDuplicateOfTask(
      {
        title: "支持 Windows 远端的 Cursor 文件打开",
        description: "Windows 远端支持已列入 t3-extend 看板待办 `TE-1`，功能尚未实现。",
        projectKey: "proj-t3-extend",
        projectLabel: "t3-extend",
        sourceEnvironmentId: envId,
        sourceThreadId: threadId,
      },
      te1,
    ),
  ).toBe(true);

  expect(
    isCandidateDuplicateOfTask(
      {
        title: "为 Cursor 内置 SSH 隧道支持 Windows 远端",
        description: "后续在现有隧道方案上补齐 Windows 远端。",
        projectKey: "proj-t3-extend",
        projectLabel: "t3-extend",
        sourceEnvironmentId: envId,
        sourceThreadId: threadId,
      },
      te1,
    ),
  ).toBe(true);

  expect(
    isCandidateDuplicateOfTask(
      {
        title: "给远程 Cursor 内置 SSH 隧道增加自动重连",
        description: "网络短暂波动断开后自动恢复隧道连接。",
        projectKey: "proj-t3-extend",
        projectLabel: "t3-extend",
        sourceEnvironmentId: envId,
        sourceThreadId: threadId,
      },
      te1,
    ),
  ).toBe(false);

  const mr1 = {
    code: "MR-1",
    title: "aiforhere：跟进 Gemini 3.8 Flash 涨价（1/1）与 Gemini 4 缓存写收费（1/12）定价修改",
    stage: "todo",
    projectKey: "github.com/simpleeve/model-router-huang",
    projectLabel: "model-router",
    sourceEnvironmentId: envId,
    sourceThreadId: ThreadId.make("thread-bot-pricing"),
  };
  expect(
    isCandidateDuplicateOfTask(
      {
        title:
          "SundayRouter：跟进 Gemini 3.8 Flash 涨价（1/1）与 Gemini 4 缓存写收费（1/12）定价修改",
        projectKey: "proj-sunday-pool",
        projectLabel: "sunday-pool",
        sourceEnvironmentId: envId,
        sourceThreadId: ThreadId.make("thread-bot-pricing"),
      },
      mr1,
    ),
  ).toBe(false);

  const prompt = buildThreadExtractPrompt({
    mode: "todos",
    threadTitle: "Cursor 打开远程文件",
    projectLabel: "t3-extend",
    transcript: "[Assistant]\n已创建看板待办卡 TE-1。",
    maxItems: 3,
    existingTasks: [
      {
        code: "TE-1",
        title: te1.title,
        status: "todo",
        sameThread: true,
      },
    ],
  });
  expect(prompt).toContain("Already Tracked (DO NOT duplicate or rephrase any of these):");
  expect(prompt).toContain("[task TE-1 | todo | this thread]");
});

it.effect(
  "runs quick-capture immediate create + async enrichment, manual extract/split deduplicating existing tasks, and helper model settings",
  () =>
    Effect.gen(function* () {
      const envId = EnvironmentId.make("env-intake-test");
      const projId = ProjectId.make("proj-t3x");
      const ordinaryThreadId = ThreadId.make("thread-ordinary-chat");
      const helperPrompts: Array<string> = [];

      const messages = [
        {
          role: "user" as const,
          text: "先支持 macos/linux，windows 开一个 backlog 和看板待办卡，回头顺手加上连接自动重连",
          runId: null,
          streaming: false,
        },
        {
          role: "assistant" as const,
          text: "已完成本期实现，并已创建 Windows 远端支持的看板待办卡 TE-1。",
          runId: "run-followup",
          streaming: false,
        },
      ];

      const stubTextGen = {
        generateTranscriptionPostProcessing: (input: { readonly prompt: string }) =>
          Effect.sync(() => {
            helperPrompts.push(input.prompt);
            if (input.prompt.includes("User Quick Note:")) {
              return {
                transcription: JSON.stringify({
                  title: "深色模式优化按钮对比度",
                  description: "修复登录按钮在深色主题下文字看不清的问题。",
                  projectKey: "logical:t3-extend",
                  priority: "high",
                  confirmedScope: "仅调整登录页主按钮深色态对比度",
                  constraints: "",
                  acceptance: ["深色模式下按钮清晰可读"],
                }),
              };
            }
            return {
              transcription: JSON.stringify({
                items: [
                  {
                    title: "支持 Windows 远端的 Cursor 文件打开",
                    description: "Windows 远端支持已列入 t3-extend 看板待办 `TE-1`，功能尚未实现。",
                    priority: "medium",
                    rawInput: "windows 开一个 backlog 和看板待办卡",
                    confirmedScope: "在已有待办 `TE-1` 下实现 Windows 远端支持",
                    constraints: "",
                    acceptance: [],
                  },
                  {
                    title: "给远程 Cursor 内置 SSH 隧道增加自动重连",
                    description: "弱网断线后自动重建隧道。",
                    priority: "low",
                    rawInput: "回头顺手加上连接自动重连",
                    confirmedScope: "",
                    constraints: "",
                    acceptance: ["弱网断线后自动重连"],
                  },
                ],
              }),
            };
          }),
      } as unknown as TextGeneration["Service"];

      const stubThreads = {
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed(
            threadId === ordinaryThreadId
              ? ({
                  id: ordinaryThreadId,
                  projectId: projId,
                  title: "Cursor 打开远程文件",
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: ordinaryThreadId,
                  },
                  latestRunId: "run-followup",
                  activeRunId: null,
                  status: "completed",
                  deletedAt: null,
                  archivedAt: null,
                } as never)
              : (null as never),
          ),
        getThreadRecords: () => Effect.succeed({ messages } as never),
      } as unknown as ThreadManagementService["Service"];

      const stubProjects = {
        snapshot: Effect.succeed({
          projects: [
            {
              id: projId,
              title: "t3-extend",
              workspaceRoot: "/tmp/t3-extend",
              deletedAt: null,
            },
          ],
        }),
        getById: (id: ProjectId) =>
          Effect.succeed(
            id === projId
              ? Option.some({ id: projId, title: "t3-extend", workspaceRoot: "/tmp/t3-extend" })
              : Option.none(),
          ),
      } as unknown as ProjectService["Service"];

      const stubProviders = {
        getProviders: Effect.succeed([
          {
            instanceId: ProviderInstanceId.make("codex"),
            driver: "codex",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models: [{ slug: "gpt-5.4-mini", name: "GPT-5.4 Mini", supportsTextGeneration: true }],
          },
        ]),
      } as unknown as ProviderRegistry["Service"];

      const stubSettings = {
        getSettings: Effect.succeed({
          providerInstances: [],
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
          },
          textGenerationModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
          },
        }),
      } as unknown as ServerSettingsService["Service"];

      const stubEnv = {
        getEnvironmentId: Effect.succeed(envId),
      } as unknown as ServerEnvironment["Service"];

      const deps = Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3x-fork-intake-test-" }),
        Layer.succeed(TextGeneration, stubTextGen),
        Layer.succeed(ThreadManagementService, stubThreads),
        Layer.succeed(ProjectService, stubProjects),
        Layer.succeed(ProviderRegistry, stubProviders),
        Layer.succeed(ServerSettingsService, stubSettings),
        Layer.succeed(ServerEnvironment, stubEnv),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const testLayer = ForkBoardIntakeService.layer.pipe(
        Layer.provideMerge(ForkBoardService.layer),
        Layer.provideMerge(deps),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const board = yield* ForkBoardService.ForkBoardService;
          const intake = yield* ForkBoardIntakeService.ForkBoardIntakeService;

          // 1. Existing board task TE-1 created directly from the thread.
          const te1 = yield* board.createTask({
            title: "远程 Cursor 内置 SSH 隧道支持 Windows 远端宿主",
            stage: "todo",
            projectKey: projId,
            projectLabel: "t3-extend",
            sourceEnvironmentId: envId,
            sourceThreadId: ordinaryThreadId,
          });
          expect(te1.code).toBe("TE-1");

          // 2. Quick capture creates card immediately and enriches asynchronously with project match.
          const captured = yield* intake.quickCapture({
            rawText: "t3-extend 登录按钮在深色模式下看不清，回头调下对比度",
            knownProjects: [{ projectKey: "logical:t3-extend", label: "t3-extend" }],
          });
          expect(captured.stage).toBe("todo");
          yield* intake.drain;

          const enriched = yield* board.getTask(captured.id);
          expect(enriched.title).toBe("深色模式优化按钮对比度");
          expect(enriched.projectKey).toBe("logical:t3-extend");
          expect(enriched.priority).toBe("high");
          expect(enriched.acceptance).toHaveLength(1);

          // 3. Manual extractFromThread(mode: "todos") injects TE-1 into prompt and filters it out.
          const todosResult = yield* intake.extractFromThread({
            threadId: ordinaryThreadId,
            mode: "todos",
          });
          expect(helperPrompts.at(-1)).toContain("[task TE-1 | todo | this thread]");
          expect(todosResult.items.map((item) => item.title)).toEqual([
            "给远程 Cursor 内置 SSH 隧道增加自动重连",
          ]);

          // 4. Manual extractFromThread(mode: "split") + batchCreateTasks
          const splitResult = yield* intake.extractFromThread({
            threadId: ordinaryThreadId,
            mode: "split",
          });
          expect(splitResult.items).toHaveLength(2);
          const batchCreated = yield* board.batchCreateTasks(
            splitResult.items.map((item) => ({
              title: item.title,
              description: item.description,
              stage: "todo" as const,
              projectKey: splitResult.projectKey,
              projectLabel: splitResult.projectLabel,
              sourceEnvironmentId: splitResult.sourceEnvironmentId,
              sourceThreadId: splitResult.sourceThreadId,
            })),
          );
          expect(batchCreated).toHaveLength(2);

          // 5. Helper model selection persists and reflects in snapshot.
          const modelSelection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
          };
          const updatedSettings = yield* board.updateIntakeSettings({
            helperModelSelection: modelSelection,
          });
          expect(updatedSettings.helperModelSelection).toEqual(modelSelection);
          expect((yield* board.snapshot).intakeSettings?.helperModelSelection).toEqual(
            modelSelection,
          );
        }),
      ).pipe(Effect.provide(testLayer));
    }),
);

it("matches known projects conservatively by name, repo tail, and folded separators without false positives", () => {
  const knownProjects = [
    { projectKey: "github.com/simpleeve/t3-extend", label: "t3-extend" },
    { projectKey: "github.com/org/anti", label: "anti" },
    { projectKey: "github.com/org/deploy", label: "deploy" },
    { projectKey: "github.com/org/deploy-newapi", label: "deploy-newapi" },
    { projectKey: "github.com/org/alpha", label: "alpha" },
    { projectKey: "github.com/org/beta-service", label: "beta-service" },
    { projectKey: "github.com/org/my-backend-api", label: "Backend Portal" },
    { projectKey: "proj:zh-board", label: "看板助手" },
    { projectKey: "proj:zh-single", label: "看" },
    { projectKey: "\0no-project", label: "No project" },
  ] as const;

  // Folded separator match: t3extend -> t3-extend.
  expect(matchKnownProjectFromText("t3extend 的 bot 项目加个自动整理重试", knownProjects)).toEqual({
    projectKey: "github.com/simpleeve/t3-extend",
    label: "t3-extend",
  });

  // Word-boundary protection: hyphenated/underscore/substring words must not false-match.
  expect(matchKnownProjectFromText("Fix anti-aliasing and antibody rendering", knownProjects)).toBe(
    null,
  );
  expect(matchKnownProjectFromText("Update t3-extend-docs README", knownProjects)).toBe(null);

  // Placeholder "No project" and 1-char CJK project names are ignored.
  expect(matchKnownProjectFromText("No project needed for this note", knownProjects)).toBe(null);
  expect(matchKnownProjectFromText("看下日志里有没有异常", knownProjects)).toBe(null);
  expect(matchKnownProjectFromText("修复看板助手的同步状态", knownProjects)).toEqual({
    projectKey: "proj:zh-board",
    label: "看板助手",
  });

  // Repo tail derived from host/owner/repo canonical key.
  expect(matchKnownProjectFromText("排查 my-backend-api 超时", knownProjects)).toEqual({
    projectKey: "github.com/org/my-backend-api",
    label: "Backend Portal",
  });

  // Ambiguity protection: strictly longer containing match wins; mutually non-containing or tied returns null.
  expect(matchKnownProjectFromText("修复 deploy-newapi 的 deploy 脚本", knownProjects)).toEqual({
    projectKey: "github.com/org/deploy-newapi",
    label: "deploy-newapi",
  });
  expect(matchKnownProjectFromText("联调 alpha 和 beta-service", knownProjects)).toBe(null);
  expect(
    matchKnownProjectFromText("t3-extend 升级", [
      { projectKey: "key-a", label: "t3-extend" },
      { projectKey: "key-b", label: "t3-extend" },
    ]),
  ).toBe(null);
});

it.effect(
  "deduplicates merged projects, applies local project fallback on model failure, exposes failed status, and supports retry and manual edit/archive cleanup",
  () =>
    Effect.gen(function* () {
      const envId = EnvironmentId.make("env-intake-resilience");
      const t3xProjId = ProjectId.make("proj-t3-extend-local");
      const routerProjId = ProjectId.make("proj-model-router-local");
      const helperPrompts: Array<string> = [];
      let shouldFail = true;
      let holdGate: Deferred.Deferred<void> | null = null;
      let startedGate: Deferred.Deferred<void> | null = null;

      const stubTextGen = {
        generateTranscriptionPostProcessing: (input: { readonly prompt: string }) =>
          Effect.gen(function* () {
            helperPrompts.push(input.prompt);
            if (startedGate !== null) {
              yield* Deferred.succeed(startedGate, undefined);
            }
            if (holdGate !== null) {
              yield* Deferred.await(holdGate);
            }
            if (shouldFail) {
              return yield* new TextGenerationError({
                operation: "generateTranscriptionPostProcessing",
                detail: "Codex CLI (`codex`) is required but not available on PATH.",
              });
            }
            return {
              transcription: JSON.stringify({
                title: "支持看板后台整理失败重试",
                description: "当默认模型不可用时展示失败原因并允许一键重试。",
                projectKey: "github.com/simpleeve/t3-extend",
                priority: "high",
                confirmedScope: "补齐状态透传与重试按钮",
                constraints: "",
                acceptance: ["失败态可见且可重试"],
              }),
            };
          }),
      } as unknown as TextGeneration["Service"];

      const stubThreads = {
        getThreadShell: () => Effect.succeed(null),
        getThreadRecords: () => Effect.succeed({ messages: [] } as never),
      } as unknown as ThreadManagementService["Service"];

      const stubProjects = {
        snapshot: Effect.succeed({
          projects: [
            {
              id: t3xProjId,
              title: "t3-extend",
              workspaceRoot: "/tmp/t3-extend",
              repositoryIdentity: {
                canonicalKey: "github.com/simpleeve/t3-extend",
              },
              deletedAt: null,
            },
            {
              id: routerProjId,
              title: "model-router",
              workspaceRoot: "/tmp/model-router",
              repositoryIdentity: {
                canonicalKey: "github.com/simpleeve/model-router",
              },
              deletedAt: null,
            },
          ],
        }),
        getById: () => Effect.succeedNone,
      } as unknown as ProjectService["Service"];

      const stubProviders = {
        getProviders: Effect.succeed([
          {
            instanceId: ProviderInstanceId.make("codex"),
            driver: "codex",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models: [{ slug: "gpt-5.4-mini", name: "GPT-5.4 Mini", supportsTextGeneration: true }],
          },
        ]),
      } as unknown as ProviderRegistry["Service"];

      const stubSettings = {
        getSettings: Effect.succeed({
          providerInstances: {},
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
          },
          textGenerationModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4-mini",
          },
        }),
      } as unknown as ServerSettingsService["Service"];

      const stubEnv = {
        getEnvironmentId: Effect.succeed(envId),
      } as unknown as ServerEnvironment["Service"];

      const deps = Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3x-fork-intake-resilience-" }),
        Layer.succeed(TextGeneration, stubTextGen),
        Layer.succeed(ThreadManagementService, stubThreads),
        Layer.succeed(ProjectService, stubProjects),
        Layer.succeed(ProviderRegistry, stubProviders),
        Layer.succeed(ServerSettingsService, stubSettings),
        Layer.succeed(ServerEnvironment, stubEnv),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const testLayer = ForkBoardIntakeService.layer.pipe(
        Layer.provideMerge(ForkBoardService.layer),
        Layer.provideMerge(deps),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const board = yield* ForkBoardService.ForkBoardService;
          const intake = yield* ForkBoardIntakeService.ForkBoardIntakeService;
          const clientKnownProjects = [
            { projectKey: "github.com/simpleeve/t3-extend", label: "t3-extend" },
          ];

          // 1. Quick capture with client knownProjects immediately matches t3-extend (TE-1) and deduplicates mergedProjects in prompt.
          const first = yield* intake.quickCapture({
            rawText: "t3extend 的 bot 项目需要支持失败重试",
            knownProjects: clientKnownProjects,
          });
          expect(first.code).toBe("TE-1");
          expect(first.projectKey).toBe("github.com/simpleeve/t3-extend");
          yield* intake.drain;

          // Prompt must include t3-extend only once (client canonicalKey, not duplicated with local proj-t3-extend-local).
          const firstPrompt = helperPrompts.at(-1) ?? "";
          expect(firstPrompt.match(/t3-extend/gu)).toHaveLength(2); // once in projectKey, once in label (single line)
          expect(firstPrompt).not.toContain(t3xProjId);
          expect(firstPrompt).toContain("github.com/simpleeve/model-router");

          // Snapshot surfaces the failure cleanly instead of swallowing it.
          const failedSnapshot = yield* board.snapshot;
          expect(failedSnapshot.enrichmentStatuses).toEqual([
            expect.objectContaining({
              taskId: first.id,
              state: "failed",
              error: expect.stringContaining("Codex CLI"),
            }),
          ]);

          // 2. When captured without client knownProjects and model fails, local fallback matches server-known project.
          const second = yield* intake.quickCapture({
            rawText: "modelrouter 需要支持缓存命中统计",
          });
          expect(second.projectKey).toBeNull();
          yield* intake.drain;
          const secondAfterFail = yield* board.getTask(second.id);
          expect(secondAfterFail.projectKey).toBe("github.com/simpleeve/model-router");
          expect(secondAfterFail.projectLabel).toBe("model-router");
          expect(
            (yield* board.snapshot).enrichmentStatuses?.find((entry) => entry.taskId === second.id),
          ).toMatchObject({ state: "failed" });

          // 3. Once the helper model recovers, retryEnrichment succeeds and clears failed status.
          shouldFail = false;
          yield* intake.retryEnrichment({
            taskId: first.id,
            knownProjects: clientKnownProjects,
          });
          yield* intake.drain;

          const retried = yield* board.getTask(first.id);
          expect(retried.title).toBe("支持看板后台整理失败重试");
          expect(retried.projectKey).toBe("github.com/simpleeve/t3-extend");
          expect(retried.priority).toBe("high");
          expect(retried.acceptance).toHaveLength(1);
          expect(
            (yield* board.snapshot).enrichmentStatuses?.some((entry) => entry.taskId === first.id),
          ).toBe(false);

          // 4. Manual update clears failed status on second task; archive clears status and rejects retry.
          yield* board.updateTask({ taskId: second.id, title: "手动改写标题" });
          expect(
            (yield* board.snapshot).enrichmentStatuses?.some((entry) => entry.taskId === second.id),
          ).toBe(false);

          shouldFail = true;
          const third = yield* intake.quickCapture({
            rawText: "待归档的任务",
          });
          yield* intake.drain;
          expect(
            (yield* board.snapshot).enrichmentStatuses?.some((entry) => entry.taskId === third.id),
          ).toBe(true);
          yield* board.archiveTask(third.id);
          expect(
            (yield* board.snapshot).enrichmentStatuses?.some((entry) => entry.taskId === third.id),
          ).toBe(false);
          const archivedRetryExit = yield* Effect.exit(
            intake.retryEnrichment({ taskId: third.id }),
          );
          expect(Exit.isFailure(archivedRetryExit)).toBe(true);

          // 5. In-flight enrichment does not overwrite a task whose title was manually edited.
          shouldFail = false;
          startedGate = yield* Deferred.make<void>();
          holdGate = yield* Deferred.make<void>();
          const fourth = yield* intake.quickCapture({
            rawText: "初始速记标题",
            knownProjects: clientKnownProjects,
          });
          yield* Deferred.await(startedGate);
          yield* board.updateTask({ taskId: fourth.id, title: "用户手动修改后的标题" });
          yield* Deferred.succeed(holdGate, undefined);
          holdGate = null;
          startedGate = null;
          yield* intake.drain;
          expect((yield* board.getTask(fourth.id)).title).toBe("用户手动修改后的标题");
        }),
      ).pipe(Effect.provide(testLayer));
    }),
);

it("infers board task kinds across Chinese and English notes", () => {
  expect(inferForkBoardTaskKind("修复看板粘贴图片后报错白屏")).toBe("bug");
  expect(inferForkBoardTaskKind("fix(board): crash when opening archived card")).toBe("bug");
  expect(inferForkBoardTaskKind("t3extend 看板录入做几点优化：\n1、多行输入\n2、贴图")).toBe(
    "improvement",
  );
  expect(inferForkBoardTaskKind("重构 websocket 重连队列")).toBe("improvement");
  expect(inferForkBoardTaskKind("新增导出看板为 CSV 功能")).toBe("feature");
  expect(inferForkBoardTaskKind("调研 SQLite FTS5 在跨主机搜索中的延迟")).toBe("research");
  expect(inferForkBoardTaskKind("升级 Electron 依赖并更新发版 workflow")).toBe("chore");
  expect(inferForkBoardTaskKind("给首页放一个入口")).toBe("feature");
});

it.effect(
  "backfills task_kind once when migrating legacy board tables without overwriting later nulls",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE fork_board_tasks (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT 'todo',
      project_key TEXT,
      project_label TEXT,
      primary_bot_id TEXT NOT NULL DEFAULT 'bot:primary',
      preferred_environment_id TEXT,
      priority TEXT NOT NULL DEFAULT 'medium',
      raw_input TEXT NOT NULL DEFAULT '',
      confirmed_scope TEXT NOT NULL DEFAULT '',
      constraints TEXT NOT NULL DEFAULT '',
      acceptance_json TEXT NOT NULL DEFAULT '[]',
      manual_needs_you INTEGER NOT NULL DEFAULT 0,
      manual_needs_you_reason TEXT,
      sort_order REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    )`;
      yield* sql`INSERT INTO fork_board_tasks (
      id, code, title, description, stage, priority, raw_input, created_at, updated_at
    ) VALUES (
      'task:legacy-1', 'TE-99', '修复旧版本崩溃报错', '', 'todo', 'high', '', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
    )`;

      const { ensureForkBoardTables } = yield* Effect.promise(() => import("./schema.ts"));
      yield* ensureForkBoardTables();

      const firstPass = yield* sql<{ readonly task_kind: string | null }>`
      SELECT task_kind FROM fork_board_tasks WHERE id = 'task:legacy-1'
    `;
      expect(firstPass[0]?.task_kind).toBe("bug");

      // Clearing task_kind explicitly to NULL must survive subsequent server restarts.
      yield* sql`UPDATE fork_board_tasks SET task_kind = NULL WHERE id = 'task:legacy-1'`;
      yield* ensureForkBoardTables();

      const secondPass = yield* sql<{ readonly task_kind: string | null }>`
      SELECT task_kind FROM fork_board_tasks WHERE id = 'task:legacy-1'
    `;
      expect(secondPass[0]?.task_kind).toBeNull();
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "claims pending image and file attachments on board tasks, copies text sidecars, cleans removed or deleted files, and rejects invalid ids",
  () =>
    Effect.gen(function* () {
      const board = yield* ForkBoardService.ForkBoardService;
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const writePendingPng = (payload: Uint8Array) =>
        Effect.gen(function* () {
          const pendingId = ChatAttachmentId.make(createPendingAttachmentId());
          yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
          yield* fs.writeFile(path.join(config.attachmentsDir, `${pendingId}.png`), payload);
          return pendingId;
        });

      const writePendingPdfWithSidecar = (payload: Uint8Array, extractedText: string) =>
        Effect.gen(function* () {
          const pendingId = ChatAttachmentId.make(createPendingAttachmentId(".pdf"));
          yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
          const pdfPath = path.join(config.attachmentsDir, `${pendingId}.pdf`);
          yield* fs.writeFile(pdfPath, payload);
          yield* fs.writeFileString(`${pdfPath}.txt`, extractedText);
          return pendingId;
        });

      const firstBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
      const pdfBytes = new TextEncoder().encode("%PDF-1.4 spec draft");
      const pendingFirst = yield* writePendingPng(firstBytes);
      const pendingPdf = yield* writePendingPdfWithSidecar(pdfBytes, "Extracted board spec");

      const created = yield* board.createTask({
        title: "修复登录页截图错位",
        rawInput: "第一行描述\n第二行复现步骤",
        attachments: [
          {
            type: "image",
            id: pendingFirst,
            name: "screen-1.png",
            mimeType: "image/png",
            sizeBytes: firstBytes.byteLength,
          },
        ],
      });

      expect(created.taskKind).toBe("bug");
      expect(created.attachments).toHaveLength(1);
      const claimedFirst = created.attachments![0]!;
      expect(claimedFirst.id).not.toBe(pendingFirst);
      expect(parseThreadSegmentFromAttachmentId(claimedFirst.id)).toContain("board-task-");
      const firstDiskPath = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId: claimedFirst.id,
      });
      expect(firstDiskPath).not.toBeNull();

      // Updating with a PDF file attachment keeps the first claimed image, claims the PDF + .txt sidecar.
      const withTwo = yield* board.updateTask({
        taskId: created.id,
        taskKind: "improvement",
        attachments: [
          claimedFirst,
          {
            type: "file",
            id: pendingPdf,
            name: "design-spec.pdf",
            mimeType: "application/pdf",
            sizeBytes: pdfBytes.byteLength,
          },
        ],
      });
      expect(withTwo.taskKind).toBe("improvement");
      expect(withTwo.attachments).toHaveLength(2);
      const claimedSecond = withTwo.attachments![1]!;
      expect(claimedSecond.type).toBe("file");
      const secondDiskPath = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId: claimedSecond.id,
      });
      expect(secondDiskPath).not.toBeNull();
      expect(yield* fs.readFileString(`${secondDiskPath}.txt`)).toBe("Extracted board spec");

      // Rejecting a foreign non-pending attachment id leaves the task untouched.
      const foreignExit = yield* Effect.exit(
        board.updateTask({
          taskId: created.id,
          attachments: [
            {
              type: "image",
              id: ChatAttachmentId.make("other-thread-00000000-0000-4000-8000-000000000001"),
              name: "stolen.png",
              mimeType: "image/png",
              sizeBytes: 4,
            },
          ],
        }),
      );
      expect(Exit.isFailure(foreignExit)).toBe(true);

      // Removing the first image cleans up its claimed file on disk while keeping the PDF + sidecar.
      const withOne = yield* board.updateTask({
        taskId: created.id,
        attachments: [claimedSecond],
      });
      expect(withOne.attachments).toHaveLength(1);
      expect(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: claimedFirst.id,
        }),
      ).toBeNull();
      expect(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: claimedSecond.id,
        }),
      ).not.toBeNull();

      // Deleting the task removes the remaining claimed PDF and its extracted text sidecar.
      yield* board.deleteTask(created.id);
      expect(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: claimedSecond.id,
        }),
      ).toBeNull();
      expect(yield* fs.exists(`${secondDiskPath}.txt`)).toBe(false);
    }).pipe(
      Effect.provide(
        ForkBoardService.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              NodeSqliteClient.layer({ filename: ":memory:" }),
              ServerConfig.layerTest(process.cwd(), { prefix: "t3x-fork-board-att-test-" }),
            ).pipe(Layer.provideMerge(NodeServices.layer)),
          ),
        ),
      ),
    ),
);

it.effect(
  "quickCapture supports multi-line notes, pasted images, auto taskKind refinement, and explicit kind override",
  () =>
    Effect.gen(function* () {
      const envId = EnvironmentId.make("env-capture-kind");
      const helperPrompts: Array<string> = [];

      const deps = Layer.mergeAll(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3x-fork-board-kind-test-" }),
        Layer.succeed(ServerEnvironment, {
          getEnvironmentId: Effect.succeed(envId),
        } as unknown as ServerEnvironment["Service"]),
        Layer.succeed(ProjectService, {
          snapshot: Effect.succeed({ projects: [] }),
          getById: () => Effect.succeedNone,
        } as unknown as ProjectService["Service"]),
        Layer.succeed(ThreadManagementService, {} as unknown as ThreadManagementService["Service"]),
        Layer.succeed(ProviderRegistry, {
          getProviders: Effect.succeed([]),
        } as unknown as ProviderRegistry["Service"]),
        Layer.succeed(ServerSettingsService, {
          getSettings: Effect.succeed({}),
        } as unknown as ServerSettingsService["Service"]),
        Layer.succeed(TextGeneration, {
          generateTranscriptionPostProcessing: ({ prompt }: { readonly prompt: string }) =>
            Effect.sync(() => {
              helperPrompts.push(prompt);
              return {
                transcription: JSON.stringify({
                  title: "修复看板贴图预览错位",
                  description: "多行录入后查看图片时出现偏移，需要修正容器样式。",
                  projectKey: null,
                  priority: "high",
                  taskKind: "bug",
                  confirmedScope: "修复详情抽屉与缩略图对齐",
                  constraints: "",
                  acceptance: ["贴图预览对齐无溢出"],
                }),
              };
            }),
        } as unknown as TextGeneration["Service"]),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const testLayer = ForkBoardIntakeService.layer.pipe(
        Layer.provideMerge(ForkBoardService.layer),
        Layer.provideMerge(deps),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const board = yield* ForkBoardService.ForkBoardService;
          const intake = yield* ForkBoardIntakeService.ForkBoardIntakeService;
          const config = yield* ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const pngBytes = new Uint8Array([137, 80, 78, 71, 10, 20, 30, 40]);
          const pendingOne = ChatAttachmentId.make(createPendingAttachmentId());
          const pendingTwo = ChatAttachmentId.make(createPendingAttachmentId());
          yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
          yield* fs.writeFile(path.join(config.attachmentsDir, `${pendingOne}.png`), pngBytes);
          yield* fs.writeFile(path.join(config.attachmentsDir, `${pendingTwo}.png`), pngBytes);

          // 1. Multi-line note with pasted image auto-infers immediately and refines taskKind via helper model.
          const autoTask = yield* intake.quickCapture({
            rawText: "详情页里的缩略图有点奇怪\n点开以后位置偏了",
            attachments: [
              {
                type: "image",
                id: pendingOne,
                name: "offset.png",
                mimeType: "image/png",
                sizeBytes: pngBytes.byteLength,
              },
            ],
          });
          expect(autoTask.taskKind).toBe("feature");
          expect(autoTask.rawInput).toBe("详情页里的缩略图有点奇怪\n点开以后位置偏了");
          expect(autoTask.attachments).toHaveLength(1);
          yield* intake.drain;

          expect(helperPrompts.at(-1)).toContain("Attached Files (1):");
          const enrichedAuto = yield* board.getTask(autoTask.id);
          expect(enrichedAuto.taskKind).toBe("bug");
          expect(enrichedAuto.rawInput).toBe("详情页里的缩略图有点奇怪\n点开以后位置偏了");
          expect(enrichedAuto.attachments).toHaveLength(1);

          // 2. Explicit taskKind from user is preserved even when helper model suggests another kind.
          const explicitTask = yield* intake.quickCapture({
            rawText: "整理一下需求背景\n列出两套视觉方案",
            taskKind: "research",
          });
          expect(explicitTask.taskKind).toBe("research");
          yield* intake.drain;
          expect((yield* board.getTask(explicitTask.id)).taskKind).toBe("research");

          // 3. Image-only quick capture succeeds without running text-only enrichment.
          const promptsBeforeImageOnly = helperPrompts.length;
          const imageOnly = yield* intake.quickCapture({
            rawText: "   ",
            attachments: [
              {
                type: "image",
                id: pendingTwo,
                name: "design-mock.png",
                mimeType: "image/png",
                sizeBytes: pngBytes.byteLength,
              },
            ],
          });
          yield* intake.drain;
          expect(imageOnly.title).toBe("design-mock.png");
          expect(imageOnly.taskKind).toBe("feature");
          expect(imageOnly.attachments).toHaveLength(1);
          expect(helperPrompts.length).toBe(promptsBeforeImageOnly);
        }),
      ).pipe(Effect.provide(testLayer));
    }),
);
