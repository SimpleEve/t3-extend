// oxlint-disable effecttsgo/node-builtin-import -- sets up temporary git worktree fixtures for end-to-end service tests
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { DEFAULT_UNIFIED_SETTINGS, ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../../config.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as Settings from "../../serverSettings.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as ForkRuntimeService from "./ForkRuntimeService.ts";

function gitExec(cwd: string, args: string[]): string {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

describe("ForkRuntimeService end-to-end", () => {
  it.effect(
    "scans merged, squash-merged, dirty worktrees and orphan branches, protects dirty ones, and cleans safe ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3x-runtime-e2e-" }),
        );
        const stateDir = path.join(root, "state");
        const worktreesDir = path.join(root, "worktrees");
        const repoDir = path.join(root, "repo");
        const homeDir = path.join(root, "home");
        const logsDir = path.join(stateDir, "logs");
        const browserArtifactsDir = path.join(stateDir, "browser-artifacts");
        const providerStatusCacheDir = path.join(root, "caches");
        const worktreeCheckoutCacheDir = path.join(providerStatusCacheDir, "worktree-checkouts");
        yield* fs.makeDirectory(stateDir, { recursive: true });
        yield* fs.makeDirectory(worktreesDir, { recursive: true });
        yield* fs.makeDirectory(repoDir, { recursive: true });
        yield* fs.makeDirectory(homeDir, { recursive: true });
        yield* fs.makeDirectory(logsDir, { recursive: true });
        yield* fs.makeDirectory(browserArtifactsDir, { recursive: true });
        yield* fs.makeDirectory(worktreeCheckoutCacheDir, { recursive: true });

        // Initialize main repository.
        gitExec(repoDir, ["init", "-b", "main"]);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(repoDir, "README.md"), "hello\n"),
        );
        gitExec(repoDir, ["add", "README.md"]);
        gitExec(repoDir, ["commit", "-m", "initial"]);

        // 1. Multi-commit squash-merged linked worktree (should be classified SAFE as squash-merged).
        const wtSquashed = path.join(worktreesDir, "wt-squashed");
        gitExec(repoDir, ["worktree", "add", "-b", "feat/squashed", wtSquashed]);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(wtSquashed, "feature.txt"), "part 1\n"),
        );
        gitExec(wtSquashed, ["add", "feature.txt"]);
        gitExec(wtSquashed, ["commit", "-m", "feat work 1"]);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(wtSquashed, "feature.txt"), "part 1\npart 2\n"),
        );
        gitExec(wtSquashed, ["commit", "-am", "feat work 2"]);
        gitExec(repoDir, ["merge", "--squash", "feat/squashed"]);
        gitExec(repoDir, ["commit", "-m", "feat: squashed (#42)"]);

        // 2. Dirty external worktree (should be LOCKED with uncommitted-changes).
        const wtDirty = path.join(root, "repo-dirty-external");
        gitExec(repoDir, ["worktree", "add", "-b", "feat/dirty", wtDirty]);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(wtDirty, "dirty.txt"), "uncommitted\n"),
        );

        // 3. Orphan merged local branch with no worktree.
        gitExec(repoDir, ["checkout", "-b", "feat/orphan-merged"]);
        gitExec(repoDir, ["checkout", "main"]);

        // 4. Workspace caches (one safe, one heavy caution) + T3 runtime rotated log cache.
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(repoDir, ".turbo"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(repoDir, ".turbo", "run.log"), "c".repeat(2048));
          await NodeFSP.writeFile(NodePath.join(repoDir, "Cargo.toml"), "[package]\nname='demo'\n");
          await NodeFSP.mkdir(NodePath.join(repoDir, "target", "debug"), { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(repoDir, "target", "debug", "demo.rlib"),
            "r".repeat(4096),
          );
          await NodeFSP.writeFile(NodePath.join(logsDir, "server.trace.ndjson"), "live\n");
          await NodeFSP.writeFile(
            NodePath.join(logsDir, "server.trace.ndjson.1"),
            "l".repeat(2048),
          );
        });

        const testConfig = {
          stateDir,
          worktreesDir,
          logsDir,
          browserArtifactsDir,
          providerStatusCacheDir,
          worktreeCheckoutCacheDir,
        } as unknown as ServerConfig.ServerConfig["Service"];

        const mockProjectStore = ProjectStore.ProjectStoreV2.of({
          list: () =>
            Effect.succeed([
              {
                projectId: ProjectId.make("proj-e2e"),
                title: "demo-repo",
                workspaceRoot: repoDir,
              },
            ] as never),
        } as never);

        const mockProjections = ProjectionStore.ProjectionStoreV2.of({
          getShellSnapshot: () => Effect.succeed({ threads: [], archivedThreads: [] } as never),
        } as never);

        let runningTerminals: Array<{
          readonly status: string;
          readonly worktreePath: string | null;
          readonly cwd: string;
        }> = [];
        const mockTerminals = TerminalManager.TerminalManager.of({
          listMetadata: Effect.sync(() => runningTerminals),
        } as never);

        const mockPortDiscovery = PortScanner.PortDiscovery.of({
          scanBackground: () => Effect.succeed([]),
          stopServer: () => Effect.void,
        } as never);

        const mockGitManager = GitManager.GitManager.of({
          branchPullRequest: () => Effect.succeed(null),
          invalidateStatus: () => Effect.void,
        } as never);

        const mockSettings = Settings.ServerSettingsService.of({
          getSettings: Effect.succeed(DEFAULT_UNIFIED_SETTINGS),
        } as never);

        const mockProcessRunner = ProcessRunner.ProcessRunner.of({
          run: () =>
            Effect.succeed({
              stdout: "",
              stderr: "",
              code: 0,
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
            } as never),
        });

        const configLayer = Layer.succeed(ServerConfig.ServerConfig, testConfig);
        const gitLayer = GitVcsDriver.layer.pipe(
          Layer.provide(
            ProcessRunner.layer.pipe(
              Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, configLayer)),
            ),
          ),
        );
        const deps = Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(HostProcess.HomeDirectory, homeDir),
          Layer.succeed(HostProcess.Environment, { XDG_CACHE_HOME: path.join(homeDir, ".cache") }),
          configLayer,
          Layer.succeed(ProjectStore.ProjectStoreV2, mockProjectStore),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, mockProjections),
          Layer.succeed(TerminalManager.TerminalManager, mockTerminals),
          Layer.succeed(PortScanner.PortDiscovery, mockPortDiscovery),
          Layer.succeed(GitManager.GitManager, mockGitManager),
          Layer.succeed(Settings.ServerSettingsService, mockSettings),
          Layer.succeed(ProcessRunner.ProcessRunner, mockProcessRunner),
          gitLayer,
        );

        const runtimeLayer = ForkRuntimeService.layer.pipe(Layer.provide(deps));

        yield* Effect.gen(function* () {
          const runtime = yield* ForkRuntimeService.ForkRuntimeService;
          const snap = yield* runtime.snapshot({ refresh: true });

          const squashedEntry = snap.worktrees.find((w) => w.branch === "feat/squashed");
          const dirtyEntry = snap.worktrees.find((w) => w.branch === "feat/dirty");
          const orphanBranch = snap.orphanBranches.find((b) => b.branch === "feat/orphan-merged");

          expect(squashedEntry).toBeDefined();
          expect(squashedEntry?.status).toBe("safe");
          expect(squashedEntry?.mergeKind).toBe("squash-merged");
          expect(squashedEntry?.isExternal).toBe(false);

          expect(dirtyEntry).toBeDefined();
          expect(dirtyEntry?.status).toBe("locked");
          expect(dirtyEntry?.isExternal).toBe(true);
          expect(dirtyEntry?.dirtyFileCount).toBe(1);
          expect(dirtyEntry?.lockReasons).toContain("uncommitted-changes");

          expect(orphanBranch).toBeDefined();
          expect(orphanBranch?.mergeKind).toBe("merged");

          const turboCache = snap.caches.find((c) => c.kind === "turbo-cache");
          const rustTarget = snap.caches.find((c) => c.kind === "rust-target");
          const rotatedLogs = snap.caches.find((c) => c.kind === "t3-rotated-logs");
          expect(turboCache?.status).toBe("safe");
          expect(rustTarget?.status).toBe("caution");
          expect(rotatedLogs?.status).toBe("safe");

          // Refuse cleaning caution cache unless explicitly confirmed.
          const refusedCaution = yield* runtime.cleanCaches({
            cacheIds: [rustTarget!.id],
            allowCaution: false,
          });
          expect(refusedCaution.cleanedCount).toBe(0);
          expect(refusedCaution.failures).toHaveLength(1);
          expect(yield* fs.exists(NodePath.join(repoDir, "target"))).toBe(true);

          // A running terminal inside the repo protects its workspace caches from cleanup,
          // while an unrelated terminal in a parent folder does not falsely lock child repos.
          runningTerminals = [{ status: "running", worktreePath: null, cwd: repoDir }];
          const protectedRes = yield* runtime.cleanCaches({
            cacheIds: [turboCache!.id],
            allowCaution: false,
          });
          expect(protectedRes.cleanedCount).toBe(0);
          expect(protectedRes.failures).toHaveLength(1);
          expect(yield* fs.exists(NodePath.join(repoDir, ".turbo"))).toBe(true);

          runningTerminals = [
            { status: "running", worktreePath: null, cwd: NodePath.dirname(repoDir) },
          ];
          const parentTermSnap = yield* runtime.snapshot({ refresh: true });
          expect(parentTermSnap.caches.find((c) => c.id === turboCache!.id)?.status).toBe("safe");
          runningTerminals = [];

          // Refuse non-force removal of dirty worktree.
          const refused = yield* runtime.removeWorktree({
            repositoryPath: repoDir,
            worktreePath: wtDirty,
            deleteBranch: true,
            force: false,
          });
          expect(refused.removed).toBe(false);
          expect(yield* fs.exists(wtDirty)).toBe(true);

          // Safe cleanup removes squashed worktree + branches + safe caches, leaving dirty worktree and caution target intact.
          const cleaned = yield* runtime.cleanSafe({
            deleteBranchesWithWorktrees: true,
            includeOrphanBrowsers: false,
            includeSafeCaches: true,
          });
          expect(cleaned.removedWorktrees).toBe(1);
          expect(cleaned.deletedBranches).toBe(2);
          expect(cleaned.cleanedCaches).toBe(2);
          expect(yield* fs.exists(wtSquashed)).toBe(false);
          expect(yield* fs.exists(wtDirty)).toBe(true);
          expect(yield* fs.exists(NodePath.join(repoDir, ".turbo"))).toBe(false);
          expect(yield* fs.exists(NodePath.join(logsDir, "server.trace.ndjson.1"))).toBe(false);
          expect(yield* fs.exists(NodePath.join(logsDir, "server.trace.ndjson"))).toBe(true);
          expect(yield* fs.exists(NodePath.join(repoDir, "target"))).toBe(true);

          // Explicit confirmation cleans the heavy caution cache.
          const cleanedCaution = yield* runtime.cleanCaches({
            cacheIds: [rustTarget!.id],
            allowCaution: true,
          });
          expect(cleanedCaution.cleanedCount).toBe(1);
          expect(cleanedCaution.diskBytesFreed).toBeGreaterThan(0);
          expect(yield* fs.exists(NodePath.join(repoDir, "target"))).toBe(false);

          // Verify idle reclaim toggle persists.
          const updated = yield* runtime.setIdleBrowserReclaim({
            enabled: false,
            timeoutMinutes: 15,
          });
          expect(updated).toEqual({ enabled: false, timeoutMinutes: 15 });
          const after = yield* runtime.snapshot({ refresh: true });
          expect(after.idleBrowserReclaimEnabled).toBe(false);
          expect(after.idleBrowserTimeoutMinutes).toBe(15);
          expect(after.worktrees.map((w) => w.branch)).toEqual(["feat/dirty"]);
          expect(after.orphanBranches).toEqual([]);
        }).pipe(Effect.provide(runtimeLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
