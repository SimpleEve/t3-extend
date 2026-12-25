// fork: Effect service managing git worktrees, merged local branches, and headless test browsers.
import {
  type ForkRuntimeCleanCachesInput,
  type ForkRuntimeCleanCachesResult,
  type ForkRuntimeCleanOrphanBrowsersResult,
  type ForkRuntimeCleanSafeInput,
  type ForkRuntimeCleanSafeResult,
  type ForkRuntimeDeleteBranchInput,
  type ForkRuntimeDeleteBranchResult,
  ForkRuntimeError,
  type ForkRuntimeKillHeadlessBrowserInput,
  type ForkRuntimeKillHeadlessBrowserResult,
  type ForkRuntimeRemoveWorktreeInput,
  type ForkRuntimeRemoveWorktreeResult,
  type ForkRuntimeSetIdleBrowserReclaimInput,
  type ForkRuntimeSetIdleBrowserReclaimResult,
  type ForkRuntimeSnapshot,
  type ForkRuntimeSnapshotInput,
  GitCommandError,
  IsoDateTime,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  trimAsciiWhitespace,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as Settings from "../../serverSettings.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import {
  removeLinkedWorktreeInSection,
  WORKTREE_REMOVE_TIMEOUT_MS,
} from "../../vcs/worktreeRemoval.ts";
import { withWorkspaceLease } from "../../workspace/workspaceLease.ts";
import * as SharedWorktrees from "../SharedWorktrees.ts";
import {
  cleanScannedCacheRecord,
  scanRuntimeCaches,
  type WorkspaceCacheScanTarget,
} from "./cacheInventory.ts";
import {
  detectHeadlessBrowsers,
  readLiveProcessTable,
  readProcessThreadEnvs,
  terminateProcessTree,
} from "./headlessBrowsers.ts";
import {
  invalidateWorktreeSizeCache,
  parseWorktreeListPorcelain,
  resolveMergeStatus,
  resolveRepositoryBaseRef,
  scanProjectWorktreesAndBranches,
  type WorktreeThreadAssociation,
} from "./worktreeInventory.ts";

const PersistedRuntimeConfig = Schema.Struct({
  idleBrowserReclaimEnabled: Schema.Boolean,
  idleBrowserTimeoutMinutes: Schema.Number,
});
type PersistedRuntimeConfig = typeof PersistedRuntimeConfig.Type;

const decodePersistedConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PersistedRuntimeConfig),
);
const encodePersistedConfig = Schema.encodeSync(Schema.fromJsonString(PersistedRuntimeConfig));

const DEFAULT_CONFIG: PersistedRuntimeConfig = {
  idleBrowserReclaimEnabled: true,
  idleBrowserTimeoutMinutes: 10,
};

const IDLE_SWEEP_INTERVAL = Duration.minutes(2);
const GIT_TIMEOUT_MS = 10_000;

function isThreadActive(thread: OrchestrationV2ThreadShell): boolean {
  return (
    thread.activeRunId !== null ||
    thread.status === "running" ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
    thread.pendingRuntimeRequest !== null
  );
}

function threadLastActivityIso(thread: OrchestrationV2ThreadShell): string | null {
  const candidates = [
    thread.latestRunCompletedAt,
    thread.latestRunStartedAt,
    thread.latestRunRequestedAt,
    thread.latestUserMessageAt,
    thread.createdAt,
  ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)]));
  if (candidates.length === 0) return null;
  return DateTime.formatIso(DateTime.makeUnsafe(Math.max(...candidates)));
}

export class ForkRuntimeService extends Context.Service<
  ForkRuntimeService,
  {
    readonly snapshot: (
      input?: ForkRuntimeSnapshotInput,
    ) => Effect.Effect<ForkRuntimeSnapshot, ForkRuntimeError>;
    readonly removeWorktree: (
      input: ForkRuntimeRemoveWorktreeInput,
    ) => Effect.Effect<ForkRuntimeRemoveWorktreeResult, ForkRuntimeError>;
    readonly deleteBranch: (
      input: ForkRuntimeDeleteBranchInput,
    ) => Effect.Effect<ForkRuntimeDeleteBranchResult, ForkRuntimeError>;
    readonly killHeadlessBrowser: (
      input: ForkRuntimeKillHeadlessBrowserInput,
    ) => Effect.Effect<ForkRuntimeKillHeadlessBrowserResult, ForkRuntimeError>;
    readonly cleanOrphanBrowsers: Effect.Effect<
      ForkRuntimeCleanOrphanBrowsersResult,
      ForkRuntimeError
    >;
    readonly cleanCaches: (
      input: ForkRuntimeCleanCachesInput,
    ) => Effect.Effect<ForkRuntimeCleanCachesResult, ForkRuntimeError>;
    readonly cleanSafe: (
      input: ForkRuntimeCleanSafeInput,
    ) => Effect.Effect<ForkRuntimeCleanSafeResult, ForkRuntimeError>;
    readonly setIdleBrowserReclaim: (
      input: ForkRuntimeSetIdleBrowserReclaimInput,
    ) => Effect.Effect<ForkRuntimeSetIdleBrowserReclaimResult, ForkRuntimeError>;
  }
>()("t3/fork/runtime/ForkRuntimeService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const portDiscovery = yield* PortScanner.PortDiscovery;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const settingsService = yield* Settings.ServerSettingsService;
  const sharedWorktrees = yield* SharedWorktrees.SharedWorktreePolicy;
  const processRunner = yield* ProcessRunner.ProcessRunner;

  const caseInsensitive = platform === "darwin" || platform === "win32";
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return caseInsensitive ? resolved.normalize("NFC").toLowerCase() : resolved;
  };
  const realKey = (target: string) =>
    fs.realPath(target).pipe(
      Effect.map(pathKey),
      Effect.orElseSucceed(() => pathKey(target)),
    );

  const configPath = path.join(config.stateDir, "fork-runtime.json");
  const serverProfilesDir = path.join(config.stateDir, "server-browser", "profiles");

  const loadedConfig = yield* fs.readFileString(configPath).pipe(
    Effect.flatMap(decodePersistedConfig),
    Effect.map((parsed) => ({
      idleBrowserReclaimEnabled: parsed.idleBrowserReclaimEnabled,
      idleBrowserTimeoutMinutes: Math.max(
        1,
        Math.min(180, Math.round(parsed.idleBrowserTimeoutMinutes)),
      ),
    })),
    Effect.orElseSucceed(() => DEFAULT_CONFIG),
  );
  const configRef = yield* Ref.make<PersistedRuntimeConfig>(loadedConfig);

  const readThreadContext = Effect.fn("ForkRuntimeService.readThreadContext")(function* () {
    const projects = yield* projectStore
      .list({ includeDeleted: false })
      .pipe(Effect.orElseSucceed(() => []));
    const shell = yield* projections.getShellSnapshot().pipe(
      NodeSqliteClient.readOnly,
      Effect.orElseSucceed(() => ({ threads: [] })),
    );
    const activeThreadIds = new Set<ThreadId>();
    const threadTitles = new Map<ThreadId, string>();
    const threadsByWorktreeKey = new Map<string, WorktreeThreadAssociation[]>();
    const threadWorktreeKeyById = new Map<ThreadId, string>();

    for (const thread of shell.threads) {
      threadTitles.set(thread.id, thread.title);
      const active = isThreadActive(thread);
      if (active) activeThreadIds.add(thread.id);
      if (thread.worktreePath !== null) {
        const key = yield* realKey(thread.worktreePath);
        threadWorktreeKeyById.set(thread.id, key);
        let list = threadsByWorktreeKey.get(key);
        if (!list) {
          list = [];
          threadsByWorktreeKey.set(key, list);
        }
        list.push({
          threadId: thread.id,
          title: thread.title,
          active,
          lastActivityIso: threadLastActivityIso(thread),
        });
      }
    }

    return {
      projects,
      threads: shell.threads,
      activeThreadIds,
      threadTitles,
      threadsByWorktreeKey,
      threadWorktreeKeyById,
    };
  });

  const scanHeadlessBrowsers = Effect.fn("ForkRuntimeService.scanHeadlessBrowsers")(
    function* (input: {
      readonly activeThreadIds: ReadonlySet<ThreadId>;
      readonly threadTitles: ReadonlyMap<ThreadId, string>;
    }) {
      const processes = yield* readLiveProcessTable().pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
      );
      const candidatePids = processes
        .filter((proc) => /chrom|firefox|webkit|playwright|headless/i.test(proc.command))
        .map((proc) => proc.pid);
      const envThreadIds = yield* readProcessThreadEnvs(candidatePids).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
      );
      const entries = detectHeadlessBrowsers({
        processes,
        envThreadIds,
        activeThreadIds: input.activeThreadIds,
        threadTitles: input.threadTitles,
        serverProfilesDir,
        ownServerPid: process.pid,
      });
      return { processes, entries };
    },
  );

  const isSameOrWithin = (parentKey: string, childKey: string) =>
    childKey === parentKey ||
    (childKey.length > parentKey.length &&
      childKey.startsWith(parentKey) &&
      (parentKey.endsWith(path.sep) ||
        childKey[parentKey.length] === path.sep ||
        childKey[parentKey.length] === "/"));

  const collectLiveWorkspaceActivity = Effect.fn("ForkRuntimeService.collectLiveWorkspaceActivity")(
    function* () {
      const threadCtx = yield* readThreadContext();
      const homeKey = yield* realKey(home);
      const isBroadRoot = (targetKey: string) =>
        targetKey === homeKey || targetKey === pathKey(path.parse(targetKey).root);

      const activeTerminalPaths: string[] = [];
      const activeTerminalWorktreePaths: string[] = [];
      const terminalList = yield* terminals.listMetadata.pipe(Effect.orElseSucceed(() => []));
      for (const term of terminalList) {
        if (term.status !== "starting" && term.status !== "running") continue;
        if (term.worktreePath) {
          activeTerminalPaths.push(term.worktreePath);
          activeTerminalWorktreePaths.push(term.worktreePath);
        }
        if (term.cwd) activeTerminalPaths.push(term.cwd);
      }

      const activeTerminalKeys = new Set<string>(
        yield* Effect.forEach(activeTerminalPaths, realKey),
      );

      const projectRootKeyById = new Map<string, string>();
      for (const project of threadCtx.projects) {
        projectRootKeyById.set(project.projectId, yield* realKey(project.workspaceRoot));
      }

      const discoveredServers = yield* portDiscovery
        .scanBackground()
        .pipe(Effect.orElseSucceed(() => []));
      const portsByWorktreeKey = new Map<string, number[]>();
      const activeWorkspaceKeys = new Set<string>();
      const addActiveWorkspace = (key: string) => {
        if (!isBroadRoot(key)) activeWorkspaceKeys.add(key);
      };
      const threadById = new Map(threadCtx.threads.map((thread) => [thread.id, thread]));

      for (const wtPath of activeTerminalWorktreePaths) {
        addActiveWorkspace(yield* realKey(wtPath));
      }

      for (const rootKey of projectRootKeyById.values()) {
        if (isBroadRoot(rootKey)) continue;
        for (const termKey of activeTerminalKeys) {
          if (isSameOrWithin(rootKey, termKey)) {
            activeWorkspaceKeys.add(rootKey);
            break;
          }
        }
      }

      for (const thread of threadCtx.threads) {
        if (!threadCtx.activeThreadIds.has(thread.id)) continue;
        if (thread.worktreePath !== null) {
          addActiveWorkspace(yield* realKey(thread.worktreePath));
        } else {
          const rootKey = projectRootKeyById.get(thread.projectId);
          if (rootKey !== undefined) addActiveWorkspace(rootKey);
        }
      }

      for (const server of discoveredServers) {
        const ownerThreadId = server.terminal?.threadId ?? server.agent?.threadId ?? null;
        if (ownerThreadId === null) continue;
        const wtKey = threadCtx.threadWorktreeKeyById.get(ownerThreadId);
        if (wtKey !== undefined) {
          addActiveWorkspace(wtKey);
          let list = portsByWorktreeKey.get(wtKey);
          if (!list) {
            list = [];
            portsByWorktreeKey.set(wtKey, list);
          }
          if (!list.includes(server.port)) list.push(server.port);
        } else {
          const ownerThread = threadById.get(ownerThreadId);
          if (ownerThread) {
            const rootKey = projectRootKeyById.get(ownerThread.projectId);
            if (rootKey !== undefined) addActiveWorkspace(rootKey);
          }
        }
      }

      return {
        threadCtx,
        activeTerminalPaths,
        activeTerminalKeys,
        portsByWorktreeKey,
        activeWorkspaceKeys,
      };
    },
  );

  const isPathOverlappingActive = (
    targetKey: string,
    activeWorkspaceKeys: ReadonlySet<string>,
    activeTerminalKeys: ReadonlySet<string>,
  ) => {
    for (const activeKey of activeWorkspaceKeys) {
      if (isSameOrWithin(activeKey, targetKey) || isSameOrWithin(targetKey, activeKey)) {
        return true;
      }
    }
    for (const termKey of activeTerminalKeys) {
      if (isSameOrWithin(targetKey, termKey)) {
        return true;
      }
    }
    return false;
  };

  const scanAllState = Effect.fn("ForkRuntimeService.scanAllState")(function* (input: {
    readonly forceRefresh: boolean;
    readonly includeBrowsers?: boolean;
    readonly includeCaches?: boolean;
  }) {
    const includeBrowsers = input.includeBrowsers !== false;
    const includeCaches = input.includeCaches !== false;
    const runtimeConfig = yield* Ref.get(configRef);
    const {
      threadCtx,
      activeTerminalPaths,
      activeTerminalKeys,
      portsByWorktreeKey,
      activeWorkspaceKeys,
    } = yield* collectLiveWorkspaceActivity();

    const seenRepos = new Set<string>();
    const allWorktrees: ForkRuntimeSnapshot["worktrees"][number][] = [];
    const allBranches: ForkRuntimeSnapshot["orphanBranches"][number][] = [];
    const cacheProjectTargets: WorkspaceCacheScanTarget[] = [];

    for (const project of threadCtx.projects) {
      const repoKey = yield* realKey(project.workspaceRoot);
      if (seenRepos.has(repoKey)) continue;
      seenRepos.add(repoKey);

      const scanned = yield* scanProjectWorktreesAndBranches({
        projectId: project.projectId,
        projectName: project.title,
        workspaceRoot: project.workspaceRoot,
        threadsByWorktreeKey: threadCtx.threadsByWorktreeKey,
        activeTerminalPaths,
        portsByWorktreeKey,
        forceRefresh: input.forceRefresh,
      }).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, git),
        Effect.provideService(GitManager.GitManager, gitManager),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ServerConfig.ServerConfig, config),
        Effect.provideService(Settings.ServerSettingsService, settingsService),
        Effect.provideService(SharedWorktrees.SharedWorktreePolicy, sharedWorktrees),
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.HomeDirectory, home),
      );
      allWorktrees.push(...scanned.worktrees);
      allBranches.push(...scanned.orphanBranches);

      if (includeCaches) {
        // Skip worktrees already queued as safe-to-delete so cache cleanup never double-counts them.
        const retainedWorktreePaths = scanned.worktrees
          .filter((wt) => wt.status !== "safe")
          .map((wt) => wt.worktreePath);
        const repoPath = scanned.worktrees[0]?.repositoryPath ?? project.workspaceRoot;
        cacheProjectTargets.push({
          projectId: project.projectId,
          projectName: project.title,
          repositoryPath: repoPath,
          workspacePaths: [repoPath, ...retainedWorktreePaths],
        });
      }
    }

    const headlessBrowsers = includeBrowsers
      ? (yield* scanHeadlessBrowsers({
          activeThreadIds: threadCtx.activeThreadIds,
          threadTitles: threadCtx.threadTitles,
        })).entries
      : [];

    const cacheRecords = includeCaches
      ? yield* scanRuntimeCaches({
          projects: cacheProjectTargets,
          activeWorkspaceKeys,
          activeTerminalKeys,
          headlessBrowsers,
          forceRefresh: input.forceRefresh,
        }).pipe(
          Effect.provideService(ServerConfig.ServerConfig, config),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(GitVcsDriver.GitVcsDriver, git),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Environment, env),
        )
      : [];

    const nowMs = yield* Clock.currentTimeMillis;
    const snapshotValue: ForkRuntimeSnapshot = {
      scannedAt: IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs))),
      idleBrowserReclaimEnabled: runtimeConfig.idleBrowserReclaimEnabled,
      idleBrowserTimeoutMinutes: runtimeConfig.idleBrowserTimeoutMinutes,
      worktrees: allWorktrees,
      orphanBranches: allBranches,
      headlessBrowsers: [...headlessBrowsers],
      caches: cacheRecords.map((record) => record.entry),
    };
    return { snapshot: snapshotValue, cacheRecords };
  });

  const snapshot: ForkRuntimeService["Service"]["snapshot"] = Effect.fn(
    "ForkRuntimeService.snapshot",
  )(function* (input) {
    const state = yield* scanAllState({ forceRefresh: input?.refresh === true });
    return state.snapshot;
  });

  const cleanupGit = Effect.fn("ForkRuntimeService.cleanupGit")(function* (
    args: ReadonlyArray<string>,
    cwd: string,
  ) {
    const result = yield* git.execute({
      operation: "ForkRuntimeService.cleanupGit",
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
      appendTruncationMarker: true,
    });
    if (result.exitCode !== 0) {
      return yield* new GitCommandError({
        operation: "ForkRuntimeService.cleanupGit",
        command: "git worktree remove",
        cwd,
        detail: result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
      });
    }
  });

  const deleteLocalBranchInternal = Effect.fn("ForkRuntimeService.deleteLocalBranchInternal")(
    function* (input: {
      readonly repositoryPath: string;
      readonly branch: string;
      readonly allowForce: boolean;
    }) {
      const { baseRef, defaultBranch } = yield* resolveRepositoryBaseRef(git, input.repositoryPath);
      if (input.branch === defaultBranch || input.branch === "main" || input.branch === "master") {
        return { deleted: false, reason: "Refusing to delete the default branch." };
      }

      // First try safe `git branch -d`.
      const safeDelete = yield* git
        .execute({
          operation: "ForkRuntimeService.deleteBranchSafe",
          cwd: input.repositoryPath,
          args: ["branch", "-d", "--", input.branch],
          allowNonZeroExit: true,
          timeoutMs: GIT_TIMEOUT_MS,
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (safeDelete !== null && safeDelete.exitCode === 0) {
        return { deleted: true, reason: null };
      }

      if (!input.allowForce) {
        // Verify squash/gone status before using -D.
        const headRes = yield* git
          .execute({
            operation: "ForkRuntimeService.resolveBranchHead",
            cwd: input.repositoryPath,
            args: ["rev-parse", "--verify", "--quiet", `refs/heads/${input.branch}`],
            allowNonZeroExit: true,
            timeoutMs: GIT_TIMEOUT_MS,
          })
          .pipe(Effect.orElseSucceed(() => null));
        const headSha =
          headRes !== null && headRes.exitCode === 0 ? trimAsciiWhitespace(headRes.stdout) : null;
        const merge = yield* resolveMergeStatus({
          git,
          gitManager,
          repositoryPath: input.repositoryPath,
          checkCwd: input.repositoryPath,
          baseRef,
          defaultBranch,
          branch: input.branch,
          headSha,
          upstreamTrack: "",
          lookupPullRequest: false,
        });
        if (merge.mergeKind === "unmerged") {
          return {
            deleted: false,
            reason:
              safeDelete?.stderr.trim().split(/\r?\n/)[0] ||
              "Branch is not fully merged into the default branch.",
          };
        }
      }

      const forceDelete = yield* git
        .execute({
          operation: "ForkRuntimeService.deleteBranchForce",
          cwd: input.repositoryPath,
          args: ["branch", "-D", "--", input.branch],
          allowNonZeroExit: true,
          timeoutMs: GIT_TIMEOUT_MS,
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (forceDelete !== null && forceDelete.exitCode === 0) {
        return { deleted: true, reason: null };
      }
      return {
        deleted: false,
        reason: forceDelete?.stderr.trim().split(/\r?\n/)[0] || "Failed to delete local branch.",
      };
    },
  );

  const removeWorktree: ForkRuntimeService["Service"]["removeWorktree"] = Effect.fn(
    "ForkRuntimeService.removeWorktree",
  )(function* (input) {
    const { snapshot: current } = yield* scanAllState({
      forceRefresh: false,
      includeBrowsers: false,
      includeCaches: false,
    });
    const targetKey = yield* realKey(input.worktreePath);
    const entry = current.worktrees.find((wt) => wt.id === targetKey);

    if (!entry) {
      return {
        removed: false,
        branchDeleted: false,
        stoppedPorts: [],
        bytesFreed: 0,
        reason: "Worktree not found or is the main checkout.",
      };
    }

    if (
      entry.lockReasons.includes("active-thread") ||
      entry.lockReasons.includes("active-terminal") ||
      entry.lockReasons.includes("shared-official") ||
      entry.lockReasons.includes("main-checkout")
    ) {
      return {
        removed: false,
        branchDeleted: false,
        stoppedPorts: [],
        bytesFreed: 0,
        reason: `Worktree is protected (${entry.lockReasons.join(", ")}).`,
      };
    }

    const force = input.force === true;
    if (entry.status !== "safe" && !force) {
      return {
        removed: false,
        branchDeleted: false,
        stoppedPorts: [],
        bytesFreed: 0,
        reason: "Worktree has local changes, unpushed commits, or is not merged.",
      };
    }

    // Stop any listening servers still confirmed to belong to threads in this worktree.
    const stoppedPorts: number[] = [];
    if (entry.listeningPorts.length > 0) {
      const threadCtx = yield* readThreadContext();
      const servers = yield* portDiscovery.scanBackground().pipe(Effect.orElseSucceed(() => []));
      for (const port of entry.listeningPorts) {
        const match = servers.find((s) => {
          if (s.port !== port || s.pid === null) return false;
          const ownerThreadId = s.terminal?.threadId ?? s.agent?.threadId ?? null;
          return (
            ownerThreadId !== null &&
            threadCtx.threadWorktreeKeyById.get(ownerThreadId) === entry.id
          );
        });
        if (match?.pid !== null && match?.pid !== undefined) {
          const stopped = yield* portDiscovery
            .stopServer({ pid: match.pid, port: match.port })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (stopped) stoppedPorts.push(match.port);
        }
      }
    }

    const removalError = yield* withWorkspaceLease(
      entry.worktreePath,
      sharedWorktrees
        .exclusive({ cwd: entry.repositoryPath, path: entry.worktreePath }, (section) =>
          removeLinkedWorktreeInSection(section, {
            operation: "ForkRuntimeService.removeWorktree",
            cwd: entry.repositoryPath,
            worktreePath: entry.worktreePath,
            force,
            allowUntracked: force,
            execute: git.execute,
            run: cleanupGit,
          }),
        )
        .pipe(
          Effect.as(null as string | null),
          Effect.catchTags({
            SharedWorktreeRefused: (err) => Effect.succeed(err.reason),
          }),
          Effect.catch((error) =>
            Effect.succeed(
              error instanceof Error
                ? (error.message.split(/\r?\n/)[0] ?? error.message)
                : String(error),
            ),
          ),
          Effect.provideService(ServerConfig.ServerConfig, config),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
    );

    if (removalError !== null) {
      return {
        removed: false,
        branchDeleted: false,
        stoppedPorts,
        bytesFreed: 0,
        reason: removalError,
      };
    }

    // Prune stale git worktree records and invalidate caches.
    yield* git
      .execute({
        operation: "ForkRuntimeService.worktreePrune",
        cwd: entry.repositoryPath,
        args: ["worktree", "prune"],
        allowNonZeroExit: true,
        timeoutMs: GIT_TIMEOUT_MS,
      })
      .pipe(Effect.ignore);
    invalidateWorktreeSizeCache(entry.worktreePath);
    yield* gitManager.invalidateStatus(entry.repositoryPath).pipe(Effect.ignore);

    let branchDeleted = false;
    if (input.deleteBranch === true && entry.branch !== null) {
      const brResult = yield* deleteLocalBranchInternal({
        repositoryPath: entry.repositoryPath,
        branch: entry.branch,
        allowForce: force || entry.mergeKind !== "unmerged",
      });
      branchDeleted = brResult.deleted;
    }

    return {
      removed: true,
      branchDeleted,
      stoppedPorts,
      bytesFreed: entry.bytes ?? 0,
      reason: null,
    };
  });

  const deleteBranch: ForkRuntimeService["Service"]["deleteBranch"] = Effect.fn(
    "ForkRuntimeService.deleteBranch",
  )(function* (input) {
    // Verify branch is not checked out in any active worktree.
    const wtListRes = yield* git
      .execute({
        operation: "ForkRuntimeService.verifyBranchNotCheckedOut",
        cwd: input.repositoryPath,
        args: ["worktree", "list", "--porcelain"],
        allowNonZeroExit: true,
        timeoutMs: GIT_TIMEOUT_MS,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (wtListRes !== null && wtListRes.exitCode === 0) {
      const checkedOut = parseWorktreeListPorcelain(wtListRes.stdout).some(
        (wt) => wt.branch === input.branch,
      );
      if (checkedOut) {
        return {
          deleted: false,
          reason: "Branch is currently checked out in a worktree.",
        };
      }
    }

    const result = yield* deleteLocalBranchInternal({
      repositoryPath: input.repositoryPath,
      branch: input.branch,
      allowForce: input.force === true,
    });
    if (result.deleted) {
      yield* gitManager.invalidateStatus(input.repositoryPath).pipe(Effect.ignore);
    }
    return result;
  });

  const killHeadlessBrowser: ForkRuntimeService["Service"]["killHeadlessBrowser"] = Effect.fn(
    "ForkRuntimeService.killHeadlessBrowser",
  )(function* (input) {
    const threadCtx = yield* readThreadContext();
    const { processes, entries } = yield* scanHeadlessBrowsers({
      activeThreadIds: threadCtx.activeThreadIds,
      threadTitles: threadCtx.threadTitles,
    });
    const target = entries.find((entry) => entry.pid === input.pid);
    if (!target) {
      return {
        killed: false,
        pid: input.pid,
        bytesFreed: 0,
        reason: "Process is not a recognized headless browser or already exited.",
      };
    }
    if (target.status === "active-test" && input.force !== true) {
      return {
        killed: false,
        pid: input.pid,
        bytesFreed: 0,
        reason: "Headless browser belongs to an active test run.",
      };
    }
    const terminated = yield* terminateProcessTree({
      rootPid: target.pid,
      processes,
      ownServerPid: process.pid,
    });
    return {
      killed: terminated.killed,
      pid: target.pid,
      bytesFreed: terminated.killed ? target.rssBytes : 0,
      reason: terminated.reason,
    };
  });

  const cleanOrphanBrowsers: ForkRuntimeService["Service"]["cleanOrphanBrowsers"] = Effect.gen(
    function* () {
      const threadCtx = yield* readThreadContext();
      const { processes, entries } = yield* scanHeadlessBrowsers({
        activeThreadIds: threadCtx.activeThreadIds,
        threadTitles: threadCtx.threadTitles,
      });
      const orphans = entries.filter((entry) => entry.status === "orphan");
      let killedCount = 0;
      let bytesFreed = 0;
      const failures: string[] = [];

      for (const orphan of orphans) {
        const res = yield* terminateProcessTree({
          rootPid: orphan.pid,
          processes,
          ownServerPid: process.pid,
        });
        if (res.killed) {
          killedCount++;
          bytesFreed += orphan.rssBytes;
        } else if (res.reason) {
          failures.push(`PID ${orphan.pid}: ${res.reason}`);
        }
      }

      return { killedCount, bytesFreed, failures };
    },
  ).pipe(Effect.withSpan("ForkRuntimeService.cleanOrphanBrowsers"));

  const cleanCaches: ForkRuntimeService["Service"]["cleanCaches"] = Effect.fn(
    "ForkRuntimeService.cleanCaches",
  )(function* (input) {
    const requestedIds = [...new Set(input.cacheIds)];
    if (requestedIds.length === 0) {
      return { cleanedCount: 0, diskBytesFreed: 0, failures: [] };
    }

    // Re-scan live state so cleanup only acts on server-verified, non-protected cache records.
    const { cacheRecords } = yield* scanAllState({ forceRefresh: false });
    const recordById = new Map(cacheRecords.map((record) => [record.entry.id, record]));
    const allowCaution = input.allowCaution === true;

    let cleanedCount = 0;
    let diskBytesFreed = 0;
    const failures: string[] = [];

    for (const cacheId of requestedIds) {
      const record = recordById.get(cacheId);
      if (!record) continue;

      if (record.entry.status === "protected") {
        failures.push(`${record.entry.displayPath}: Cache is currently in use and protected.`);
        continue;
      }
      if (record.entry.status === "caution" && !allowCaution) {
        failures.push(`${record.entry.displayPath}: Heavy cache requires explicit confirmation.`);
        continue;
      }

      const runClean = cleanScannedCacheRecord(record).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.HomeDirectory, home),
      );

      const res =
        record.entry.workspacePath !== null
          ? yield* withWorkspaceLease(
              record.entry.workspacePath,
              Effect.gen(function* () {
                // Re-verify active activity inside the workspace lease to close TOCTOU races.
                const live = yield* collectLiveWorkspaceActivity();
                const wsKey = yield* realKey(record.entry.workspacePath!);
                if (
                  isPathOverlappingActive(wsKey, live.activeWorkspaceKeys, live.activeTerminalKeys)
                ) {
                  return {
                    cleaned: false,
                    bytesFreed: 0,
                    reason: "Cache is currently in use and protected.",
                  };
                }
                for (const targetPath of record.entry.paths) {
                  if (
                    isPathOverlappingActive(
                      yield* realKey(targetPath),
                      live.activeWorkspaceKeys,
                      live.activeTerminalKeys,
                    )
                  ) {
                    return {
                      cleaned: false,
                      bytesFreed: 0,
                      reason: "Cache is currently in use and protected.",
                    };
                  }
                }
                return yield* runClean;
              }),
            )
          : yield* runClean;

      if (res.cleaned) {
        cleanedCount++;
        diskBytesFreed += res.bytesFreed;
        if (record.entry.workspacePath !== null) {
          invalidateWorktreeSizeCache(record.entry.workspacePath);
        }
      } else if (res.reason) {
        failures.push(`${record.entry.displayPath}: ${res.reason}`);
      }
    }

    return { cleanedCount, diskBytesFreed, failures };
  });

  const cleanSafe: ForkRuntimeService["Service"]["cleanSafe"] = Effect.fn(
    "ForkRuntimeService.cleanSafe",
  )(function* (input) {
    const { snapshot: current } = yield* scanAllState({
      forceRefresh: false,
      includeBrowsers: false,
      includeCaches: input.includeSafeCaches === true,
    });
    const selectedWtKeys =
      input.worktreePaths !== undefined
        ? new Set(yield* Effect.forEach(input.worktreePaths, realKey))
        : null;
    const targetWorktrees = current.worktrees.filter(
      (wt) => wt.status === "safe" && (selectedWtKeys === null || selectedWtKeys.has(wt.id)),
    );

    let removedWorktrees = 0;
    let deletedBranches = 0;
    let killedBrowsers = 0;
    let cleanedCaches = 0;
    let stoppedPorts = 0;
    let diskBytesFreed = 0;
    let memoryBytesFreed = 0;
    const failures: string[] = [];

    const deleteBranchesWithWorktrees = input.deleteBranchesWithWorktrees ?? true;
    for (const wt of targetWorktrees) {
      const res = yield* removeWorktree({
        repositoryPath: wt.repositoryPath,
        worktreePath: wt.worktreePath,
        deleteBranch: deleteBranchesWithWorktrees,
        force: false,
      });
      if (res.removed) {
        removedWorktrees++;
        diskBytesFreed += res.bytesFreed;
        stoppedPorts += res.stoppedPorts.length;
        if (res.branchDeleted) deletedBranches++;
      } else if (res.reason) {
        failures.push(`${wt.branch ?? wt.worktreePath}: ${res.reason}`);
      }
    }

    const targetBranches =
      input.branches !== undefined
        ? input.branches
        : input.worktreePaths === undefined
          ? current.orphanBranches.map((br) => ({
              repositoryPath: br.repositoryPath,
              branch: br.branch,
            }))
          : [];
    for (const br of targetBranches) {
      const res = yield* deleteBranch({
        repositoryPath: br.repositoryPath,
        branch: br.branch,
        force: false,
      });
      if (res.deleted) {
        deletedBranches++;
      } else if (res.reason) {
        failures.push(`${br.branch}: ${res.reason}`);
      }
    }

    const targetCacheIds =
      input.cacheIds !== undefined
        ? input.cacheIds
        : input.includeSafeCaches === true
          ? current.caches.filter((cache) => cache.status === "safe").map((cache) => cache.id)
          : [];
    if (targetCacheIds.length > 0) {
      const cacheRes = yield* cleanCaches({
        cacheIds: targetCacheIds,
        allowCaution: false,
      });
      cleanedCaches += cacheRes.cleanedCount;
      diskBytesFreed += cacheRes.diskBytesFreed;
      failures.push(...cacheRes.failures);
    }

    if (input.includeOrphanBrowsers === true) {
      const browserRes = yield* cleanOrphanBrowsers;
      killedBrowsers += browserRes.killedCount;
      memoryBytesFreed += browserRes.bytesFreed;
      failures.push(...browserRes.failures);
    }

    return {
      removedWorktrees,
      deletedBranches,
      killedBrowsers,
      cleanedCaches,
      stoppedPorts,
      diskBytesFreed,
      memoryBytesFreed,
      failures,
    };
  });

  const setIdleBrowserReclaim: ForkRuntimeService["Service"]["setIdleBrowserReclaim"] = Effect.fn(
    "ForkRuntimeService.setIdleBrowserReclaim",
  )(function* (input) {
    const current = yield* Ref.get(configRef);
    const next: PersistedRuntimeConfig = {
      idleBrowserReclaimEnabled: input.enabled,
      idleBrowserTimeoutMinutes:
        input.timeoutMinutes !== undefined
          ? Math.max(1, Math.min(180, Math.round(input.timeoutMinutes)))
          : current.idleBrowserTimeoutMinutes,
    };
    yield* Ref.set(configRef, next);
    yield* writeFileStringAtomically({
      filePath: configPath,
      contents: encodePersistedConfig(next),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.tapError((cause) =>
        Effect.logWarning("fork runtime could not save idle browser reclaim setting", { cause }),
      ),
      Effect.mapError(
        () =>
          new ForkRuntimeError({
            code: "process_failed",
            reason: "Could not save idle browser reclaim setting.",
          }),
      ),
    );
    return {
      enabled: next.idleBrowserReclaimEnabled,
      timeoutMinutes: next.idleBrowserTimeoutMinutes,
    };
  });

  // Background sweeper: automatically reaps confirmed orphan headless browsers idle past timeout.
  const idleSweep = Effect.fn("ForkRuntimeService.idleSweep")(function* () {
    const cfg = yield* Ref.get(configRef);
    if (!cfg.idleBrowserReclaimEnabled) return;
    const minUptimeSeconds = cfg.idleBrowserTimeoutMinutes * 60;
    const threadCtx = yield* readThreadContext();
    const { processes, entries } = yield* scanHeadlessBrowsers({
      activeThreadIds: threadCtx.activeThreadIds,
      threadTitles: threadCtx.threadTitles,
    });
    const staleOrphans = entries.filter(
      (entry) => entry.status === "orphan" && entry.uptimeSeconds >= minUptimeSeconds,
    );
    if (staleOrphans.length === 0) return;

    let reaped = 0;
    let freedBytes = 0;
    for (const orphan of staleOrphans) {
      const res = yield* terminateProcessTree({
        rootPid: orphan.pid,
        processes,
        ownServerPid: process.pid,
      });
      if (res.killed) {
        reaped++;
        freedBytes += orphan.rssBytes;
      }
    }
    if (reaped > 0) {
      yield* Effect.logInfo("fork runtime auto-reclaimed orphan headless browsers", {
        reaped,
        freedBytes,
        timeoutMinutes: cfg.idleBrowserTimeoutMinutes,
      });
    }
  });

  yield* Effect.forkScoped(
    Effect.repeat(idleSweep().pipe(Effect.ignore), Schedule.spaced(IDLE_SWEEP_INTERVAL)),
  );

  return ForkRuntimeService.of({
    snapshot,
    removeWorktree,
    deleteBranch,
    killHeadlessBrowser,
    cleanOrphanBrowsers,
    cleanCaches,
    cleanSafe,
    setIdleBrowserReclaim,
  });
});

export const layer = Layer.effect(ForkRuntimeService, make);
