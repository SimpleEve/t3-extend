import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

// fork: worktree, local branch, and headless test browser management contracts.

export const FORK_RUNTIME_WS_METHODS = {
  snapshot: "forkRuntime.snapshot",
  removeWorktree: "forkRuntime.removeWorktree",
  deleteBranch: "forkRuntime.deleteBranch",
  killHeadlessBrowser: "forkRuntime.killHeadlessBrowser",
  cleanOrphanBrowsers: "forkRuntime.cleanOrphanBrowsers",
  cleanCaches: "forkRuntime.cleanCaches",
  cleanSafe: "forkRuntime.cleanSafe",
  setIdleBrowserReclaim: "forkRuntime.setIdleBrowserReclaim",
} as const;

export class ForkRuntimeError extends Schema.TaggedError<ForkRuntimeError>()("ForkRuntimeError", {
  code: Schema.Literals([
    "scan_failed",
    "not_found",
    "protected",
    "git_failed",
    "process_failed",
    "invalid_input",
  ]),
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

export const ForkRuntimeWorktreeMergeKind = Schema.Literals([
  "pr-merged",
  "merged",
  "squash-merged",
  "gone",
  "unmerged",
]);
export type ForkRuntimeWorktreeMergeKind = typeof ForkRuntimeWorktreeMergeKind.Type;

export const ForkRuntimeBranchMergeKind = Schema.Literals([
  "pr-merged",
  "merged",
  "squash-merged",
  "gone",
]);
export type ForkRuntimeBranchMergeKind = typeof ForkRuntimeBranchMergeKind.Type;

export const ForkRuntimeWorktreeLockReason = Schema.Literals([
  "active-thread",
  "active-terminal",
  "uncommitted-changes",
  "unpushed-commits",
  "shared-official",
  "main-checkout",
]);
export type ForkRuntimeWorktreeLockReason = typeof ForkRuntimeWorktreeLockReason.Type;

export const ForkRuntimeWorktreeStatus = Schema.Literals(["safe", "active", "locked"]);
export type ForkRuntimeWorktreeStatus = typeof ForkRuntimeWorktreeStatus.Type;

export const ForkRuntimeWorktreeEntry = Schema.Struct({
  id: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  projectName: Schema.String,
  repositoryPath: Schema.String,
  worktreePath: Schema.String,
  branch: Schema.NullOr(Schema.String),
  defaultBranch: Schema.NullOr(Schema.String),
  isExternal: Schema.Boolean,
  mergeKind: ForkRuntimeWorktreeMergeKind,
  prNumber: Schema.NullOr(NonNegativeInt),
  dirtyFileCount: NonNegativeInt,
  unpushedCommitCount: NonNegativeInt,
  bytes: Schema.NullOr(Schema.Number),
  lastActivityAt: Schema.NullOr(IsoDateTime),
  status: ForkRuntimeWorktreeStatus,
  lockReasons: Schema.Array(ForkRuntimeWorktreeLockReason),
  canForceDelete: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  threadTitle: Schema.NullOr(Schema.String),
  listeningPorts: Schema.Array(NonNegativeInt),
});
export type ForkRuntimeWorktreeEntry = typeof ForkRuntimeWorktreeEntry.Type;

export const ForkRuntimeOrphanBranchEntry = Schema.Struct({
  id: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  projectName: Schema.String,
  repositoryPath: Schema.String,
  branch: Schema.String,
  mergeKind: ForkRuntimeBranchMergeKind,
  prNumber: Schema.NullOr(NonNegativeInt),
  lastCommitAt: Schema.NullOr(IsoDateTime),
});
export type ForkRuntimeOrphanBranchEntry = typeof ForkRuntimeOrphanBranchEntry.Type;

export const ForkRuntimeHeadlessEngine = Schema.Literals([
  "playwright",
  "vitest",
  "puppeteer",
  "t3-preview",
  "headless-chromium",
]);
export type ForkRuntimeHeadlessEngine = typeof ForkRuntimeHeadlessEngine.Type;

export const ForkRuntimeHeadlessStatus = Schema.Literals(["orphan", "active-test", "idle"]);
export type ForkRuntimeHeadlessStatus = typeof ForkRuntimeHeadlessStatus.Type;

export const ForkRuntimeHeadlessBrowserEntry = Schema.Struct({
  pid: NonNegativeInt,
  pgid: Schema.NullOr(NonNegativeInt),
  name: Schema.String,
  engine: ForkRuntimeHeadlessEngine,
  status: ForkRuntimeHeadlessStatus,
  rssBytes: Schema.Number,
  processCount: NonNegativeInt,
  uptimeSeconds: NonNegativeInt,
  threadId: Schema.NullOr(ThreadId),
  threadTitle: Schema.NullOr(Schema.String),
  command: Schema.String,
});
export type ForkRuntimeHeadlessBrowserEntry = typeof ForkRuntimeHeadlessBrowserEntry.Type;

export const ForkRuntimeCacheScope = Schema.Literals(["workspace", "t3-runtime", "toolchain"]);
export type ForkRuntimeCacheScope = typeof ForkRuntimeCacheScope.Type;

export const ForkRuntimeCacheKind = Schema.Literals([
  // Workspace pure rebuildable caches (safe by default)
  "node-modules-cache",
  "vite-cache",
  "turbo-cache",
  "next-cache",
  "framework-build-cache",
  "tsbuildinfo",
  "linter-cache",
  "test-artifacts",
  "python-cache",
  // Workspace heavy build artifacts (slower to rebuild, opt-in)
  "rust-target",
  "gradle-build",
  "swift-build",
  "zig-cache",
  "cmake-build",
  // T3 Extend runtime caches & leftovers (safe by default)
  "t3-rotated-logs",
  "t3-browser-artifacts",
  "t3-worktree-checkout-cache",
  "t3-usage-cache",
  "t3-compile-cache",
  "t3-server-browser-cache",
  "t3-aux-cache",
  "t3-provider-temp",
  // Machine-wide developer toolchain caches (opt-in)
  "t3-native-clients-cache",
  "vite-plus-cache",
  "pnpm-cache",
  "npm-cache",
  "yarn-cache",
  "bun-cache",
  "uv-cache",
  "pip-cache",
  "go-build-cache",
  "gradle-global-cache",
  "electron-cache",
  "playwright-cache",
  "puppeteer-cache",
  "xcode-derived-data",
]);
export type ForkRuntimeCacheKind = typeof ForkRuntimeCacheKind.Type;

export const ForkRuntimeCacheSafety = Schema.Literals(["safe", "caution"]);
export type ForkRuntimeCacheSafety = typeof ForkRuntimeCacheSafety.Type;

export const ForkRuntimeCacheStatus = Schema.Literals(["safe", "caution", "protected"]);
export type ForkRuntimeCacheStatus = typeof ForkRuntimeCacheStatus.Type;

export const ForkRuntimeCacheLockReason = Schema.Literals([
  "active-workspace",
  "active-browser",
  "active-process",
]);
export type ForkRuntimeCacheLockReason = typeof ForkRuntimeCacheLockReason.Type;

export const ForkRuntimeCacheEntry = Schema.Struct({
  id: Schema.String,
  scope: ForkRuntimeCacheScope,
  kind: ForkRuntimeCacheKind,
  projectId: Schema.NullOr(ProjectId),
  projectName: Schema.NullOr(Schema.String),
  repositoryPath: Schema.NullOr(Schema.String),
  workspacePath: Schema.NullOr(Schema.String),
  displayPath: Schema.String,
  paths: Schema.Array(Schema.String),
  itemCount: NonNegativeInt,
  bytes: Schema.Number,
  lastModifiedAt: Schema.NullOr(IsoDateTime),
  safety: ForkRuntimeCacheSafety,
  status: ForkRuntimeCacheStatus,
  lockReason: Schema.NullOr(ForkRuntimeCacheLockReason),
});
export type ForkRuntimeCacheEntry = typeof ForkRuntimeCacheEntry.Type;

export const ForkRuntimeSnapshot = Schema.Struct({
  scannedAt: IsoDateTime,
  idleBrowserReclaimEnabled: Schema.Boolean,
  idleBrowserTimeoutMinutes: NonNegativeInt,
  worktrees: Schema.Array(ForkRuntimeWorktreeEntry),
  orphanBranches: Schema.Array(ForkRuntimeOrphanBranchEntry),
  headlessBrowsers: Schema.Array(ForkRuntimeHeadlessBrowserEntry),
  caches: Schema.Array(ForkRuntimeCacheEntry).pipe(
    Schema.withDecodingDefault(Effect.succeed([] as ReadonlyArray<ForkRuntimeCacheEntry>)),
  ),
});
export type ForkRuntimeSnapshot = typeof ForkRuntimeSnapshot.Type;

export const ForkRuntimeSnapshotInput = Schema.Struct({
  refresh: Schema.optional(Schema.Boolean),
});
export type ForkRuntimeSnapshotInput = typeof ForkRuntimeSnapshotInput.Type;

export const ForkRuntimeRemoveWorktreeInput = Schema.Struct({
  repositoryPath: TrimmedNonEmptyString,
  worktreePath: TrimmedNonEmptyString,
  deleteBranch: Schema.optional(Schema.Boolean),
  force: Schema.optional(Schema.Boolean),
});
export type ForkRuntimeRemoveWorktreeInput = typeof ForkRuntimeRemoveWorktreeInput.Type;

export const ForkRuntimeRemoveWorktreeResult = Schema.Struct({
  removed: Schema.Boolean,
  branchDeleted: Schema.Boolean,
  stoppedPorts: Schema.Array(NonNegativeInt),
  bytesFreed: Schema.Number,
  reason: Schema.NullOr(Schema.String),
});
export type ForkRuntimeRemoveWorktreeResult = typeof ForkRuntimeRemoveWorktreeResult.Type;

export const ForkRuntimeDeleteBranchInput = Schema.Struct({
  repositoryPath: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
  force: Schema.optional(Schema.Boolean),
});
export type ForkRuntimeDeleteBranchInput = typeof ForkRuntimeDeleteBranchInput.Type;

export const ForkRuntimeDeleteBranchResult = Schema.Struct({
  deleted: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
});
export type ForkRuntimeDeleteBranchResult = typeof ForkRuntimeDeleteBranchResult.Type;

export const ForkRuntimeKillHeadlessBrowserInput = Schema.Struct({
  pid: NonNegativeInt,
  force: Schema.optional(Schema.Boolean),
});
export type ForkRuntimeKillHeadlessBrowserInput = typeof ForkRuntimeKillHeadlessBrowserInput.Type;

export const ForkRuntimeKillHeadlessBrowserResult = Schema.Struct({
  killed: Schema.Boolean,
  pid: NonNegativeInt,
  bytesFreed: Schema.Number,
  reason: Schema.NullOr(Schema.String),
});
export type ForkRuntimeKillHeadlessBrowserResult = typeof ForkRuntimeKillHeadlessBrowserResult.Type;

export const ForkRuntimeCleanOrphanBrowsersResult = Schema.Struct({
  killedCount: NonNegativeInt,
  bytesFreed: Schema.Number,
  failures: Schema.Array(Schema.String),
});
export type ForkRuntimeCleanOrphanBrowsersResult = typeof ForkRuntimeCleanOrphanBrowsersResult.Type;

export const ForkRuntimeCleanCachesInput = Schema.Struct({
  cacheIds: Schema.Array(TrimmedNonEmptyString),
  allowCaution: Schema.optional(Schema.Boolean),
});
export type ForkRuntimeCleanCachesInput = typeof ForkRuntimeCleanCachesInput.Type;

export const ForkRuntimeCleanCachesResult = Schema.Struct({
  cleanedCount: NonNegativeInt,
  diskBytesFreed: Schema.Number,
  failures: Schema.Array(Schema.String),
});
export type ForkRuntimeCleanCachesResult = typeof ForkRuntimeCleanCachesResult.Type;

export const ForkRuntimeBranchRef = Schema.Struct({
  repositoryPath: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
});
export type ForkRuntimeBranchRef = typeof ForkRuntimeBranchRef.Type;

export const ForkRuntimeCleanSafeInput = Schema.Struct({
  worktreePaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  branches: Schema.optional(Schema.Array(ForkRuntimeBranchRef)),
  cacheIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  deleteBranchesWithWorktrees: Schema.optional(Schema.Boolean),
  includeOrphanBrowsers: Schema.optional(Schema.Boolean),
  includeSafeCaches: Schema.optional(Schema.Boolean),
});
export type ForkRuntimeCleanSafeInput = typeof ForkRuntimeCleanSafeInput.Type;

export const ForkRuntimeCleanSafeResult = Schema.Struct({
  removedWorktrees: NonNegativeInt,
  deletedBranches: NonNegativeInt,
  killedBrowsers: NonNegativeInt,
  cleanedCaches: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  stoppedPorts: NonNegativeInt,
  diskBytesFreed: Schema.Number,
  memoryBytesFreed: Schema.Number,
  failures: Schema.Array(Schema.String),
});
export type ForkRuntimeCleanSafeResult = typeof ForkRuntimeCleanSafeResult.Type;

export const ForkRuntimeSetIdleBrowserReclaimInput = Schema.Struct({
  enabled: Schema.Boolean,
  timeoutMinutes: Schema.optional(NonNegativeInt),
});
export type ForkRuntimeSetIdleBrowserReclaimInput =
  typeof ForkRuntimeSetIdleBrowserReclaimInput.Type;

export const ForkRuntimeSetIdleBrowserReclaimResult = Schema.Struct({
  enabled: Schema.Boolean,
  timeoutMinutes: NonNegativeInt,
});
export type ForkRuntimeSetIdleBrowserReclaimResult =
  typeof ForkRuntimeSetIdleBrowserReclaimResult.Type;

const ForkRuntimeRpcError = Schema.Union([ForkRuntimeError, EnvironmentAuthorizationError]);

const WsForkRuntimeSnapshotRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.snapshot, {
  payload: ForkRuntimeSnapshotInput,
  success: ForkRuntimeSnapshot,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeRemoveWorktreeRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.removeWorktree, {
  payload: ForkRuntimeRemoveWorktreeInput,
  success: ForkRuntimeRemoveWorktreeResult,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeDeleteBranchRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.deleteBranch, {
  payload: ForkRuntimeDeleteBranchInput,
  success: ForkRuntimeDeleteBranchResult,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeKillHeadlessBrowserRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.killHeadlessBrowser, {
  payload: ForkRuntimeKillHeadlessBrowserInput,
  success: ForkRuntimeKillHeadlessBrowserResult,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeCleanOrphanBrowsersRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.cleanOrphanBrowsers, {
  payload: Schema.Struct({}),
  success: ForkRuntimeCleanOrphanBrowsersResult,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeCleanCachesRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.cleanCaches, {
  payload: ForkRuntimeCleanCachesInput,
  success: ForkRuntimeCleanCachesResult,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeCleanSafeRpc = Rpc.make(FORK_RUNTIME_WS_METHODS.cleanSafe, {
  payload: ForkRuntimeCleanSafeInput,
  success: ForkRuntimeCleanSafeResult,
  error: ForkRuntimeRpcError,
});

const WsForkRuntimeSetIdleBrowserReclaimRpc = Rpc.make(
  FORK_RUNTIME_WS_METHODS.setIdleBrowserReclaim,
  {
    payload: ForkRuntimeSetIdleBrowserReclaimInput,
    success: ForkRuntimeSetIdleBrowserReclaimResult,
    error: ForkRuntimeRpcError,
  },
);

export const FORK_RUNTIME_RPCS = [
  WsForkRuntimeSnapshotRpc,
  WsForkRuntimeRemoveWorktreeRpc,
  WsForkRuntimeDeleteBranchRpc,
  WsForkRuntimeKillHeadlessBrowserRpc,
  WsForkRuntimeCleanOrphanBrowsersRpc,
  WsForkRuntimeCleanCachesRpc,
  WsForkRuntimeCleanSafeRpc,
  WsForkRuntimeSetIdleBrowserReclaimRpc,
] as const;

export const FORK_RUNTIME_GUARDED_RPC_SCOPES = {
  [FORK_RUNTIME_WS_METHODS.removeWorktree]: AuthSourceControlWriteScope,
  [FORK_RUNTIME_WS_METHODS.deleteBranch]: AuthSourceControlWriteScope,
  [FORK_RUNTIME_WS_METHODS.killHeadlessBrowser]: AuthEnvironmentMaintainScope,
  [FORK_RUNTIME_WS_METHODS.cleanOrphanBrowsers]: AuthEnvironmentMaintainScope,
  [FORK_RUNTIME_WS_METHODS.cleanCaches]: AuthEnvironmentMaintainScope,
  [FORK_RUNTIME_WS_METHODS.cleanSafe]: AuthEnvironmentMaintainScope,
  [FORK_RUNTIME_WS_METHODS.setIdleBrowserReclaim]: AuthSettingsWriteScope,
} as const;

export const FORK_RUNTIME_READ_RPC_SCOPES = {
  [FORK_RUNTIME_WS_METHODS.snapshot]: AuthOrchestrationReadScope,
} as const;

export const FORK_RUNTIME_RPC_AGGREGATES = Object.fromEntries(
  Object.values(FORK_RUNTIME_WS_METHODS).map((method) => [method, "forkRuntime"]),
) as Record<(typeof FORK_RUNTIME_WS_METHODS)[keyof typeof FORK_RUNTIME_WS_METHODS], "forkRuntime">;
