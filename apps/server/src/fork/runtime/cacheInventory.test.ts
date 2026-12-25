// oxlint-disable effecttsgo/node-builtin-import -- sets up temporary filesystem and git cache fixtures for unit tests
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import {
  cleanScannedCacheRecord,
  invalidateCacheSizeCache,
  scanRuntimeCaches,
} from "./cacheInventory.ts";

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

async function writeSizedFile(filePath: string, bytes = 2048, mtimeMs?: number) {
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
  await NodeFSP.writeFile(filePath, "x".repeat(bytes));
  if (mtimeMs !== undefined) {
    const sec = mtimeMs / 1000;
    await NodeFSP.utimes(filePath, sec, sec);
  }
}

describe("cacheInventory", () => {
  it.effect(
    "discovers workspace, T3 runtime, and toolchain caches while excluding tracked files, active files, and unmarked dirs",
    () =>
      Effect.gen(function* () {
        invalidateCacheSizeCache();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3x-cache-inv-" }),
        );
        const homeDir = path.join(root, "home");
        const xdgCache = path.join(homeDir, ".cache");
        const baseDir = path.join(root, "t3home");
        const repoDir = path.join(root, "repo");
        const activeRepoDir = path.join(root, "repo-active");

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(repoDir, { recursive: true });
          await NodeFSP.mkdir(activeRepoDir, { recursive: true });
          await NodeFSP.mkdir(homeDir, { recursive: true });

          // Initialize main repo with a tracked `coverage/` folder (must be excluded!)
          // and a plain `target/` without Cargo.toml (must be excluded!).
          gitExec(repoDir, ["init", "-b", "main"]);
          await writeSizedFile(NodePath.join(repoDir, "README.md"), 64);
          await writeSizedFile(NodePath.join(repoDir, "coverage", "tracked.txt"), 1024);
          await writeSizedFile(NodePath.join(repoDir, "target", "domain.txt"), 1024);
          gitExec(repoDir, ["add", "README.md", "coverage/tracked.txt"]);
          gitExec(repoDir, ["commit", "-m", "init"]);

          // Untracked safe caches across root and monorepo subpackages.
          await writeSizedFile(NodePath.join(repoDir, "node_modules", ".vite", "deps.js"), 4096);
          await writeSizedFile(NodePath.join(repoDir, "apps", "web", ".vite", "chunk.js"), 4096);
          await writeSizedFile(NodePath.join(repoDir, "apps", "web", "tsconfig.tsbuildinfo"), 2048);
          await writeSizedFile(
            NodePath.join(repoDir, "packages", "core", "tsconfig.tsbuildinfo"),
            2048,
          );
          await writeSizedFile(NodePath.join(repoDir, ".turbo", "cache.tar"), 4096);

          // Valid Rust crate target (has Cargo.toml -> caution).
          await writeSizedFile(NodePath.join(repoDir, "native", "worker", "Cargo.toml"), 64);
          await writeSizedFile(
            NodePath.join(repoDir, "native", "worker", "target", "debug", "app.rlib"),
            8192,
          );

          // Active workspace repo (cache must be marked protected).
          gitExec(activeRepoDir, ["init", "-b", "main"]);
          await writeSizedFile(NodePath.join(activeRepoDir, "README.md"), 32);
          gitExec(activeRepoDir, ["add", "README.md"]);
          gitExec(activeRepoDir, ["commit", "-m", "init"]);
          await writeSizedFile(NodePath.join(activeRepoDir, ".vite", "live.js"), 4096);
        });

        const baseEnvLayer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(HostProcess.HomeDirectory, homeDir),
          Layer.succeed(HostProcess.Environment, { XDG_CACHE_HOME: xdgCache }),
        );
        const runtimeLayer = ServerConfig.layerTest(repoDir, baseDir).pipe(
          Layer.provideMerge(baseEnvLayer),
        );
        const gitLayer = GitVcsDriver.layer.pipe(
          Layer.provide(ProcessRunner.layer.pipe(Layer.provideMerge(runtimeLayer))),
        );
        const fullLayer = gitLayer.pipe(Layer.provideMerge(runtimeLayer));

        const FIXED_NOW_MS = Date.UTC(2026, 11, 25, 10, 0, 0);
        yield* TestClock.setTime(FIXED_NOW_MS);

        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const nowMs = yield* Clock.currentTimeMillis;
          const oldMs = nowMs - 2 * 60 * 60 * 1000;
          const freshMs = nowMs - 10_000;

          // Populate T3 runtime caches alongside active files that must never be touched.
          yield* Effect.promise(async () => {
            await writeSizedFile(NodePath.join(config.logsDir, "server.trace.ndjson"), 2048);
            await writeSizedFile(NodePath.join(config.logsDir, "server.trace.ndjson.1"), 4096);
            await writeSizedFile(NodePath.join(config.logsDir, "server-123.heapsnapshot"), 4096);
            await writeSizedFile(
              NodePath.join(config.browserArtifactsDir, "old-shot.png"),
              4096,
              oldMs,
            );
            await writeSizedFile(
              NodePath.join(config.browserArtifactsDir, "fresh-shot.png"),
              4096,
              freshMs,
            );
            await writeSizedFile(
              NodePath.join(config.worktreeCheckoutCacheDir, "repo1", "tree1", "file.txt"),
              4096,
            );
            await writeSizedFile(
              NodePath.join(config.worktreeCheckoutCacheDir, "repo1", ".staging-123", "tmp.txt"),
              2048,
            );
            await writeSizedFile(
              NodePath.join(config.worktreeCheckoutCacheDir, "repo2", "tree2", "file.txt"),
              4096,
            );
            await writeSizedFile(NodePath.join(config.stateDir, "usage-scan-cache-v21.json"), 4096);
            await writeSizedFile(NodePath.join(config.stateDir, "settings.json"), 128);
            await writeSizedFile(
              NodePath.join(
                config.stateDir,
                "server-browser",
                "profiles",
                "default",
                "Default",
                "Cache",
                "data_0",
              ),
              4096,
            );
            await writeSizedFile(
              NodePath.join(
                config.stateDir,
                "server-browser",
                "profiles",
                "default",
                "Default",
                "Cookies",
              ),
              512,
            );
            await writeSizedFile(
              NodePath.join(xdgCache, "t3code", "compile-cache", "v1", "entry.bin"),
              4096,
            );
            await writeSizedFile(
              NodePath.join(xdgCache, "t3code", "native-clients", "android", "app.apk"),
              8192,
            );
          });

          const activeRealKey = (yield* fs.realPath(activeRepoDir)).toLowerCase();
          const records = yield* scanRuntimeCaches({
            projects: [
              {
                projectId: ProjectId.make("proj-main"),
                projectName: "main-repo",
                repositoryPath: repoDir,
                workspacePaths: [repoDir],
              },
              {
                projectId: ProjectId.make("proj-active"),
                projectName: "active-repo",
                repositoryPath: activeRepoDir,
                workspacePaths: [activeRepoDir],
              },
            ],
            activeWorkspaceKeys: new Set([activeRealKey, yield* fs.realPath(activeRepoDir)]),
            headlessBrowsers: [],
            forceRefresh: true,
          });

          const byKind = (kind: string, projectName?: string | null) =>
            records.find(
              (r) =>
                r.entry.kind === kind &&
                (projectName === undefined || r.entry.projectName === projectName),
            );

          // Git-tracked `coverage/` must NOT be discovered as cleanable test-artifacts.
          expect(byKind("test-artifacts", "main-repo")).toBeUndefined();

          // Vite cache aggregates root + monorepo subpackage into one safe entry.
          const vite = byKind("vite-cache", "main-repo");
          expect(vite).toBeDefined();
          expect(vite?.entry.status).toBe("safe");
          expect(vite?.entry.paths).toHaveLength(2);

          // tsbuildinfo aggregates both subpackages.
          const tsbi = byKind("tsbuildinfo", "main-repo");
          expect(tsbi?.entry.paths).toHaveLength(2);
          expect(tsbi?.entry.status).toBe("safe");

          // Only the Cargo.toml-backed target is discovered, NOT the unmarked top-level `target/`.
          const rustTarget = byKind("rust-target", "main-repo");
          expect(rustTarget).toBeDefined();
          expect(rustTarget?.entry.status).toBe("caution");
          expect(rustTarget?.entry.paths).toEqual([
            NodePath.join(repoDir, "native", "worker", "target"),
          ]);

          // Active workspace cache is protected.
          const activeVite = byKind("vite-cache", "active-repo");
          expect(activeVite?.entry.status).toBe("protected");
          expect(activeVite?.entry.lockReason).toBe("active-workspace");

          // T3 runtime caches discovered accurately.
          const logs = byKind("t3-rotated-logs");
          expect(logs?.entry.status).toBe("safe");
          expect(logs?.entry.paths).toHaveLength(2);

          const artifacts = byKind("t3-browser-artifacts");
          expect(artifacts?.entry.paths).toHaveLength(1);

          const usage = byKind("t3-usage-cache");
          expect(usage?.entry.paths).toHaveLength(1);

          const browserCache = byKind("t3-server-browser-cache");
          expect(browserCache?.entry.status).toBe("safe");

          const checkoutCache = byKind("t3-worktree-checkout-cache");
          expect(checkoutCache?.entry.status).toBe("safe");

          const compileCache = byKind("t3-compile-cache");
          expect(compileCache?.entry.status).toBe("safe");

          const nativeClients = byKind("t3-native-clients-cache");
          expect(nativeClients?.entry.scope).toBe("toolchain");
          expect(nativeClients?.entry.status).toBe("caution");

          // Clean rotated logs, browser cache, checkout cache, and artifacts; verify protected files stay intact.
          for (const rec of [logs!, artifacts!, usage!, browserCache!, checkoutCache!]) {
            const res = yield* cleanScannedCacheRecord(rec);
            expect(res.cleaned).toBe(true);
            expect(res.bytesFreed).toBeGreaterThan(0);
          }

          expect(yield* fs.exists(NodePath.join(config.logsDir, "server.trace.ndjson"))).toBe(true);
          expect(yield* fs.exists(NodePath.join(config.logsDir, "server.trace.ndjson.1"))).toBe(
            false,
          );
          expect(
            yield* fs.exists(NodePath.join(config.browserArtifactsDir, "fresh-shot.png")),
          ).toBe(true);
          expect(yield* fs.exists(NodePath.join(config.browserArtifactsDir, "old-shot.png"))).toBe(
            false,
          );
          expect(yield* fs.exists(NodePath.join(config.stateDir, "settings.json"))).toBe(true);
          expect(
            yield* fs.exists(
              NodePath.join(
                config.stateDir,
                "server-browser",
                "profiles",
                "default",
                "Default",
                "Cookies",
              ),
            ),
          ).toBe(true);
          expect(
            yield* fs.exists(
              NodePath.join(config.worktreeCheckoutCacheDir, "repo1", ".staging-123"),
            ),
          ).toBe(true);
          expect(
            yield* fs.exists(NodePath.join(config.worktreeCheckoutCacheDir, "repo1", "tree1")),
          ).toBe(false);
          expect(yield* fs.exists(NodePath.join(config.worktreeCheckoutCacheDir, "repo2"))).toBe(
            false,
          );
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "skips home roots and type mismatches, fails closed on git errors, and enforces active protection across nested parent/child projects",
    () =>
      Effect.gen(function* () {
        invalidateCacheSizeCache();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3x-cache-guards-" }),
        );
        const homeDir = path.join(root, "home");
        const baseDir = path.join(root, "t3home");
        const repoDir = path.join(root, "monorepo");
        const childAppDir = path.join(repoDir, "apps", "web");

        yield* Effect.promise(async () => {
          await writeSizedFile(NodePath.join(homeDir, ".cache", "user-data.bin"), 4096);
          await NodeFSP.mkdir(childAppDir, { recursive: true });
          gitExec(repoDir, ["init", "-b", "main"]);
          await writeSizedFile(NodePath.join(repoDir, "README.md"), 32);
          gitExec(repoDir, ["add", "README.md"]);
          gitExec(repoDir, ["commit", "-m", "init"]);

          // Plain file named `coverage` (must NOT match dir rule) & unmarked `.cache` without project marker.
          await writeSizedFile(NodePath.join(repoDir, "coverage"), 2048);
          await writeSizedFile(NodePath.join(repoDir, ".cache", "misc.bin"), 2048);
          // Child app cache whose workspace is active.
          await writeSizedFile(NodePath.join(childAppDir, ".vite", "live.js"), 4096);
        });

        const baseEnvLayer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(HostProcess.HomeDirectory, homeDir),
          Layer.succeed(HostProcess.Environment, { XDG_CACHE_HOME: path.join(homeDir, ".cache") }),
        );
        const runtimeLayer = ServerConfig.layerTest(repoDir, baseDir).pipe(
          Layer.provideMerge(baseEnvLayer),
        );
        const gitLayer = GitVcsDriver.layer.pipe(
          Layer.provide(ProcessRunner.layer.pipe(Layer.provideMerge(runtimeLayer))),
        );
        const fullLayer = gitLayer.pipe(Layer.provideMerge(runtimeLayer));

        yield* Effect.gen(function* () {
          const activeChildKey = (yield* fs.realPath(childAppDir)).toLowerCase();
          const records = yield* scanRuntimeCaches({
            projects: [
              {
                projectId: ProjectId.make("proj-home"),
                projectName: "home",
                repositoryPath: homeDir,
                workspacePaths: [homeDir],
              },
              {
                projectId: ProjectId.make("proj-parent"),
                projectName: "monorepo",
                repositoryPath: repoDir,
                workspacePaths: [repoDir],
              },
              {
                projectId: ProjectId.make("proj-child"),
                projectName: "web",
                repositoryPath: childAppDir,
                workspacePaths: [childAppDir],
              },
            ],
            activeWorkspaceKeys: new Set([activeChildKey, yield* fs.realPath(childAppDir)]),
            headlessBrowsers: [],
            forceRefresh: true,
            includeToolchainCaches: false,
            includeCompileCache: false,
          });

          // Home directory workspace, plain-file `coverage`, and markerless `.cache` are never matched.
          expect(records.filter((r) => r.entry.projectName === "home")).toEqual([]);
          expect(records.filter((r) => r.entry.kind === "test-artifacts")).toEqual([]);
          expect(records.filter((r) => r.entry.kind === "framework-build-cache")).toEqual([]);

          // Nested active child app produces only one protected entry, never a safe duplicate from parent.
          const viteRecords = records.filter((r) => r.entry.kind === "vite-cache");
          expect(viteRecords).toHaveLength(1);
          expect(viteRecords[0]?.entry.status).toBe("protected");
          expect(viteRecords[0]?.entry.lockReason).toBe("active-workspace");

          // Failing/truncated `git ls-files` must fail closed and emit zero workspace cache records.
          const failingGit = {
            execute: () =>
              Effect.succeed({
                stdout: "",
                stderr: "fatal: index lock failed",
                exitCode: 128,
                stdoutTruncated: false,
                stderrTruncated: false,
              }),
          } as unknown as GitVcsDriver.GitVcsDriver["Service"];

          const failClosed = yield* scanRuntimeCaches({
            projects: [
              {
                projectId: ProjectId.make("proj-child"),
                projectName: "web",
                repositoryPath: childAppDir,
                workspacePaths: [childAppDir],
              },
            ],
            activeWorkspaceKeys: new Set(),
            headlessBrowsers: [],
            forceRefresh: true,
            includeToolchainCaches: false,
            includeCompileCache: false,
          }).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, failingGit));

          expect(failClosed.filter((r) => r.entry.scope === "workspace")).toEqual([]);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
