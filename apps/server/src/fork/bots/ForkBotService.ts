import {
  clampManagedRuntimeMode,
  CommandId,
  FORK_BOT_PROJECT_ID_PREFIX,
  FORK_PRIMARY_BOT_ID,
  ForkBoardError,
  MessageId,
  ProjectId,
  RuntimeMode,
  ThreadId,
  type ForkBotGetStateInput,
  type ForkBotNewTopicInput,
  type ForkBotRecord,
  type ForkBotState,
  type ForkBotUpdateProfileInput,
  type ManagedPolicySummary,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ForkBoardService from "./ForkBoardService.ts";
import { slugifyBotId } from "./schema.ts";

const MAX_BOT_RECENT_THREADS = 50;
const MAX_BOT_FALLBACK_TITLE_CHARS = 60;

export function deriveBotTopicFallbackTitle(input: {
  readonly explicitTitle?: string | undefined;
  readonly initialMessage?: string | undefined;
}): string {
  const explicit = input.explicitTitle?.trim();
  if (explicit && explicit.length > 0) return explicit;
  const initial = input.initialMessage?.trim();
  if (initial && initial.length > 0) {
    const firstLine =
      initial
        .split(/\r?\n/u)
        .map((line) => line.replace(/\s+/gu, " ").trim())
        .find((line) => line.length > 0) ?? "";
    if (firstLine.length > 0) {
      const chars = Array.from(firstLine);
      return chars.length > MAX_BOT_FALLBACK_TITLE_CHARS
        ? `${chars
            .slice(0, MAX_BOT_FALLBACK_TITLE_CHARS - 1)
            .join("")
            .trimEnd()}…`
        : firstLine;
    }
  }
  return "New topic";
}

function isTopLevelBotTopicThread(
  thread: Pick<OrchestrationV2ThreadShell, "deletedAt" | "archivedAt" | "lineage">,
): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  if (
    thread.lineage.relationshipToParent === "subagent" ||
    thread.lineage.sideChat === true ||
    thread.lineage.workflowStep === true
  ) {
    return false;
  }
  return true;
}

function runtimeModeRank(mode: RuntimeMode): number {
  switch (mode) {
    case "approval-required":
      return 0;
    case "auto-accept-edits":
      return 1;
    case "auto":
      return 2;
    case "full-access":
      return 3;
  }
}

function resolveBotRuntimeMode(input: {
  readonly preferred: RuntimeMode;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly managedPolicy: ManagedPolicySummary | undefined;
}): RuntimeMode {
  const supported =
    input.supportedRuntimeModes && input.supportedRuntimeModes.length > 0
      ? RuntimeMode.literals.filter((mode) => input.supportedRuntimeModes!.includes(mode))
      : RuntimeMode.literals;
  const preferredRank = runtimeModeRank(input.preferred);
  const compatible = supported.includes(input.preferred)
    ? input.preferred
    : (supported
        .filter((mode) => runtimeModeRank(mode) <= preferredRank)
        .toSorted((left, right) => runtimeModeRank(right) - runtimeModeRank(left))[0] ??
      supported[0] ??
      "approval-required");
  return clampManagedRuntimeMode(input.managedPolicy, compatible, supported) ?? "approval-required";
}

export class ForkBotService extends Context.Service<
  ForkBotService,
  {
    readonly getState: (
      input?: ForkBotGetStateInput,
    ) => Effect.Effect<ForkBotState, ForkBoardError>;
    readonly updateProfile: (
      input: ForkBotUpdateProfileInput,
    ) => Effect.Effect<ForkBotState, ForkBoardError>;
    readonly newTopic: (
      input?: ForkBotNewTopicInput,
    ) => Effect.Effect<ForkBotState, ForkBoardError>;
  }
>()("t3/fork/bots/ForkBotService") {}

export const layer = Layer.effect(
  ForkBotService,
  Effect.gen(function* () {
    const board = yield* ForkBoardService.ForkBoardService;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projects = yield* ProjectService.ProjectService;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const prepareLock = Semaphore.makeUnsafe(1);
    const isForkBoardError = Schema.is(ForkBoardError);

    // Managed bot workspaces always live under the running server's baseDir so copied dev DBs never touch live dirs.
    const managedWorkspacePath = (botId: string) =>
      path.resolve(config.baseDir, "bots", slugifyBotId(botId));

    const syncWorkspaceInstructionFiles = Effect.fn("ForkBotService.syncWorkspaceInstructionFiles")(
      function* (workspacePath: string, systemPrompt: string) {
        yield* fs.makeDirectory(workspacePath, { recursive: true }).pipe(
          Effect.mapError(
            (error) =>
              new ForkBoardError({
                reason: "storage",
                message: `Could not create bot workspace ${workspacePath}: ${String(error)}`,
              }),
          ),
        );
        const content = `${systemPrompt.trim()}\n`;
        yield* fs.writeFileString(path.join(workspacePath, "AGENTS.md"), content).pipe(
          Effect.mapError(
            (error) =>
              new ForkBoardError({
                reason: "storage",
                message: `Could not write bot AGENTS.md: ${String(error)}`,
              }),
          ),
        );
        yield* fs
          .writeFileString(path.join(workspacePath, "CLAUDE.md"), content)
          .pipe(Effect.orElseSucceed(() => undefined));
      },
    );

    const resolveReadOnlyProjectId = Effect.fn("ForkBotService.resolveReadOnlyProjectId")(
      function* (bot: ForkBotRecord, workspacePath: string) {
        if (bot.projectId !== null) {
          const existing = yield* projects
            .getById(bot.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (
            Option.isSome(existing) &&
            path.resolve(existing.value.workspaceRoot) === workspacePath
          ) {
            return existing.value.id;
          }
        }
        const byRoot = yield* projects
          .getByWorkspaceRoot(workspacePath)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        return Option.isSome(byRoot) ? byRoot.value.id : null;
      },
    );

    const ensureBotWorkspaceProject = Effect.fn("ForkBotService.ensureBotWorkspaceProject")(
      function* (bot: ForkBotRecord) {
        return yield* prepareLock.withPermits(1)(
          Effect.gen(function* () {
            const workspacePath = managedWorkspacePath(bot.id);
            yield* syncWorkspaceInstructionFiles(workspacePath, bot.systemPrompt);

            const byRoot = yield* projects
              .getByWorkspaceRoot(workspacePath)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(byRoot)) {
              if (byRoot.value.title !== bot.name) {
                yield* projects
                  .update({
                    commandId: CommandId.make(`cmd:fork-bot-project-title:${yield* randomUuidV4}`),
                    projectId: byRoot.value.id,
                    title: bot.name,
                  })
                  .pipe(Effect.orElseSucceed(() => byRoot.value));
              }
              if (bot.projectId !== byRoot.value.id || bot.workspacePath !== workspacePath) {
                return yield* board.updateBotRecord(bot.id, {
                  workspacePath,
                  projectId: byRoot.value.id,
                });
              }
              return bot;
            }

            if (bot.projectId !== null) {
              const existing = yield* projects
                .getById(bot.projectId)
                .pipe(Effect.orElseSucceed(() => Option.none()));
              if (Option.isSome(existing)) {
                const rootChanged = path.resolve(existing.value.workspaceRoot) !== workspacePath;
                if (rootChanged || existing.value.title !== bot.name) {
                  yield* projects
                    .update({
                      commandId: CommandId.make(`cmd:fork-bot-project-sync:${yield* randomUuidV4}`),
                      projectId: existing.value.id,
                      ...(rootChanged ? { workspaceRoot: workspacePath } : {}),
                      ...(existing.value.title !== bot.name ? { title: bot.name } : {}),
                    })
                    .pipe(
                      rootChanged
                        ? Effect.mapError(
                            (error) =>
                              new ForkBoardError({
                                reason: "launch_failed",
                                message: `Could not relocate bot workspace project: ${error.message}`,
                              }),
                          )
                        : Effect.orElseSucceed(() => existing.value),
                    );
                }
                if (bot.workspacePath !== workspacePath) {
                  return yield* board.updateBotRecord(bot.id, { workspacePath });
                }
                return bot;
              }
            }

            const bootstrapped = yield* projects
              .bootstrap({
                commandId: CommandId.make(`cmd:fork-bot-project:${yield* randomUuidV4}`),
                projectId: ProjectId.make(`${FORK_BOT_PROJECT_ID_PREFIX}${slugifyBotId(bot.id)}`),
                title: bot.name,
                workspaceRoot: workspacePath,
                ...(bot.modelSelection === null
                  ? {}
                  : { defaultModelSelection: bot.modelSelection }),
              })
              .pipe(
                Effect.catchTags({
                  ProjectConflictError: () =>
                    projects.getByWorkspaceRoot(workspacePath).pipe(
                      Effect.flatMap((found) =>
                        Option.isSome(found)
                          ? Effect.succeed({ project: found.value, created: false })
                          : Effect.fail(
                              new ForkBoardError({
                                reason: "launch_failed",
                                message: "Bot workspace project conflict could not be resolved.",
                              }),
                            ),
                      ),
                    ),
                }),
                Effect.mapError((error) =>
                  isForkBoardError(error)
                    ? error
                    : new ForkBoardError({
                        reason: "launch_failed",
                        message: `Could not register bot workspace project: ${error.message}`,
                      }),
                ),
              );

            return yield* board.updateBotRecord(bot.id, {
              workspacePath,
              projectId: bootstrapped.project.id,
            });
          }),
        );
      },
    );

    const listRecentBotThreads = Effect.fn("ForkBotService.listRecentBotThreads")(function* (
      projectId: ProjectId | null,
    ) {
      if (projectId === null) return [] as ReadonlyArray<ThreadId>;
      const shellSnapshot = yield* orchestrator
        .getShellSnapshot()
        .pipe(Effect.orElseSucceed(() => null));
      if (shellSnapshot === null) return [] as ReadonlyArray<ThreadId>;
      return shellSnapshot.threads
        .filter((thread) => thread.projectId === projectId && isTopLevelBotTopicThread(thread))
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
        )
        .slice(0, MAX_BOT_RECENT_THREADS)
        .map((thread) => thread.id);
    });

    const resolveEffectiveActiveThreadId = Effect.fn(
      "ForkBotService.resolveEffectiveActiveThreadId",
    )(function* (
      bot: ForkBotRecord,
      projectId: ProjectId | null,
      recentThreadIds: ReadonlyArray<ThreadId>,
    ) {
      if (projectId === null) return null;
      if (bot.activeThreadId !== null) {
        const shell = yield* orchestrator
          .getThreadShell(bot.activeThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null && shell.projectId === projectId && isTopLevelBotTopicThread(shell)) {
          return bot.activeThreadId;
        }
      }
      return recentThreadIds[0] ?? null;
    });

    const buildReadOnlyState = Effect.fn("ForkBotService.buildReadOnlyState")(function* (
      bot: ForkBotRecord,
      options?: {
        readonly projectId?: ProjectId | null | undefined;
        readonly launchedThreadId?: ThreadId | undefined;
      },
    ) {
      const workspacePath = managedWorkspacePath(bot.id);
      const projectId =
        options?.projectId !== undefined
          ? options.projectId
          : yield* resolveReadOnlyProjectId(bot, workspacePath);
      const listed = yield* listRecentBotThreads(projectId);
      const launchedThreadId = options?.launchedThreadId;
      if (launchedThreadId !== undefined) {
        const recentThreadIds = listed.includes(launchedThreadId)
          ? listed
          : [launchedThreadId, ...listed].slice(0, MAX_BOT_RECENT_THREADS);
        return {
          bot: {
            ...bot,
            workspacePath,
            projectId,
            activeThreadId: launchedThreadId,
          },
          recentThreadIds,
        } satisfies ForkBotState;
      }
      const activeThreadId = yield* resolveEffectiveActiveThreadId(bot, projectId, listed);
      const recentThreadIds =
        activeThreadId !== null && !listed.includes(activeThreadId)
          ? [activeThreadId, ...listed]
          : listed;
      return {
        bot: {
          ...bot,
          workspacePath,
          projectId,
          activeThreadId,
        },
        recentThreadIds,
      } satisfies ForkBotState;
    });

    return ForkBotService.of({
      // Read-only RPC: never writes disk, registers projects, or mutates SQLite.
      getState: Effect.fn("ForkBotService.getState")(function* (input) {
        const botId = input?.botId ?? FORK_PRIMARY_BOT_ID;
        const bot = yield* board.getBot(botId);
        return yield* buildReadOnlyState(bot);
      }),
      updateProfile: Effect.fn("ForkBotService.updateProfile")(function* (input) {
        const botId = input.botId ?? FORK_PRIMARY_BOT_ID;
        const updated = yield* board.updateBotRecord(botId, {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
          ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        });
        const ready = yield* ensureBotWorkspaceProject(updated);
        return yield* buildReadOnlyState(ready, { projectId: ready.projectId });
      }),
      newTopic: Effect.fn("ForkBotService.newTopic")(function* (input) {
        const botId = input?.botId ?? FORK_PRIMARY_BOT_ID;
        const bot = yield* board.getBot(botId);
        const ready = yield* ensureBotWorkspaceProject(bot);
        if (ready.projectId === null) {
          return yield* new ForkBoardError({
            reason: "launch_failed",
            message: "Bot workspace project could not be prepared.",
          });
        }

        const [availableProviders, settings] = yield* Effect.all([
          providers.getProviders,
          settingsService.getSettings.pipe(Effect.orElseSucceed(() => null)),
        ]);
        const selection =
          input?.modelSelection ??
          resolveBotDefaultModel(
            availableProviders,
            ready.modelSelection,
            settings?.defaultModelSelection ?? null,
          );
        if (selection === null) {
          return yield* new ForkBoardError({
            reason: "launch_failed",
            message:
              "No model is available for the Master Bot. Configure a provider in Settings first.",
          });
        }

        const selectedProvider = availableProviders.find(
          (entry) => entry.instanceId === selection.instanceId,
        );
        const runtimeMode = resolveBotRuntimeMode({
          preferred: settings?.defaultRuntimeMode ?? "full-access",
          supportedRuntimeModes: selectedProvider?.supportedRuntimeModes,
          managedPolicy: settingsService.managedPolicy,
        });

        const threadId = ThreadId.make(`thread:bot:${yield* randomUuidV4}`);
        const explicitTitle = input?.title?.trim();
        const initialText = input?.initialMessage?.trim();
        const topicTitle = deriveBotTopicFallbackTitle({
          explicitTitle,
          initialMessage: initialText,
        });

        const launched = yield* launches
          .launch({
            commandId: CommandId.make(`cmd:fork-bot-topic:${yield* randomUuidV4}`),
            threadId,
            projectId: ready.projectId,
            title: topicTitle,
            generateTitle: initialText !== undefined && initialText.length > 0 && !explicitTitle,
            ...(explicitTitle ? { titleRenamed: true } : {}),
            modelSelection: selection,
            runtimeMode,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            ...(initialText && initialText.length > 0
              ? {
                  initialMessage: {
                    messageId: MessageId.make(`msg:fork-bot:${yield* randomUuidV4}`),
                    text: initialText,
                    attachments: [],
                  },
                }
              : {}),
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new ForkBoardError({
                  reason: "launch_failed",
                  message: `Could not start Master Bot topic: ${error.message}`,
                }),
            ),
          );

        const updatedBot = yield* board.updateBotRecord(ready.id, {
          activeThreadId: launched.threadId,
        });
        return yield* buildReadOnlyState(updatedBot, {
          projectId: updatedBot.projectId,
          launchedThreadId: launched.threadId,
        });
      }),
    });
  }),
);
