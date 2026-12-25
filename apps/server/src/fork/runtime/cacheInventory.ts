// fork: workspace, T3 Extend runtime, and developer toolchain cache discovery and safe cleanup.
// oxlint-disable effecttsgo/node-builtin-import -- Dirent-based bounded sizing and os.tmpdir() resolution for compile cache.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type ForkRuntimeCacheEntry,
  type ForkRuntimeCacheKind,
  type ForkRuntimeCacheLockReason,
  type ForkRuntimeCacheSafety,
  type ForkRuntimeCacheScope,
  type ForkRuntimeCacheStatus,
  type ForkRuntimeHeadlessBrowserEntry,
  IsoDateTime,
  type ProjectId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { isNonRepositoryGitStderr } from "../../vcs/GitVcsDriverCore.ts";

export type CacheCleanMode = "remove-targets" | "clear-children";

export interface ScannedCacheRecord {
  readonly entry: ForkRuntimeCacheEntry;
  readonly cleanMode: CacheCleanMode;
  readonly containmentRoot: string;
}

export interface WorkspaceCacheScanTarget {
  readonly projectId: ProjectId | null;
  readonly projectName: string;
  readonly repositoryPath: string;
  readonly workspacePaths: ReadonlyArray<string>;
}

export interface ScanRuntimeCachesOptions {
  readonly projects: ReadonlyArray<WorkspaceCacheScanTarget>;
  readonly activeWorkspaceKeys: ReadonlySet<string>;
  readonly activeTerminalKeys?: ReadonlySet<string>;
  readonly headlessBrowsers: ReadonlyArray<ForkRuntimeHeadlessBrowserEntry>;
  readonly forceRefresh: boolean;
  readonly includeToolchainCaches?: boolean;
  readonly includeCompileCache?: boolean;
  readonly artifactGraceMs?: number;
  readonly providerTempGraceMs?: number;
}

const CACHE_SIZE_ENTRY_LIMIT = 150_000;
const CACHE_SIZE_DIR_CONCURRENCY = 16;
const CACHE_SIZE_STAT_BATCH = 32;
const CACHE_SIZE_TTL_MS = 300_000;
const MAX_PACKAGE_ROOTS_PER_WORKSPACE = 80;
const GIT_TRACKED_TIMEOUT_MS = 5_000;
const DEFAULT_ARTIFACT_GRACE_MS = 5 * 60 * 1_000;
const DEFAULT_PROVIDER_TEMP_GRACE_MS = 60 * 60 * 1_000;

const MONOREPO_CONTAINER_DIRS = new Set([
  "apps",
  "packages",
  "services",
  "libs",
  "crates",
  "native",
  "modules",
  "plugins",
  "examples",
  "tooling",
  "workers",
  "clients",
]);

const SKIPPED_TOP_LEVEL_DIRS = new Set([
  "node_modules",
  "venv",
  "target",
  "dist",
  "build",
  "out",
  "vendor",
  "Pods",
]);

type WorkspaceRuleEntryType = "dir" | "file";

interface WorkspaceSafeRule {
  readonly kind: ForkRuntimeCacheKind;
  readonly entryType: WorkspaceRuleEntryType;
  readonly relativePaths: ReadonlyArray<string>;
  readonly markers?: ReadonlyArray<string>;
}

const PROJECT_MARKERS = [
  "package.json",
  "tsconfig.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "composer.json",
  "Gemfile",
] as const;

const WORKSPACE_SAFE_RULES: ReadonlyArray<WorkspaceSafeRule> = [
  { kind: "node-modules-cache", entryType: "dir", relativePaths: ["node_modules/.cache"] },
  {
    kind: "vite-cache",
    entryType: "dir",
    relativePaths: ["node_modules/.vite", "node_modules/.vite-temp", ".vite"],
  },
  { kind: "turbo-cache", entryType: "dir", relativePaths: [".turbo"] },
  { kind: "next-cache", entryType: "dir", relativePaths: [".next/cache"] },
  {
    kind: "framework-build-cache",
    entryType: "dir",
    relativePaths: [
      ".nuxt",
      ".svelte-kit",
      ".astro",
      ".parcel-cache",
      ".swc",
      ".angular/cache",
      ".rollup.cache",
      ".rpt2_cache",
      ".nx/cache",
      ".docusaurus",
      ".expo",
    ],
  },
  {
    kind: "framework-build-cache",
    entryType: "dir",
    markers: PROJECT_MARKERS,
    relativePaths: [".cache"],
  },
  {
    kind: "linter-cache",
    entryType: "file",
    relativePaths: [".eslintcache", ".stylelintcache", ".prettiercache"],
  },
  {
    kind: "test-artifacts",
    entryType: "dir",
    relativePaths: ["coverage", ".nyc_output", "playwright-report", "test-results"],
  },
  {
    kind: "python-cache",
    entryType: "dir",
    relativePaths: [
      ".pytest_cache",
      ".mypy_cache",
      ".ruff_cache",
      "__pycache__",
      "src/__pycache__",
    ],
  },
];

const WORKSPACE_CAUTION_RULES: ReadonlyArray<{
  readonly kind: ForkRuntimeCacheKind;
  readonly entryType: WorkspaceRuleEntryType;
  readonly markers: ReadonlyArray<string>;
  readonly relativePaths: ReadonlyArray<string>;
}> = [
  { kind: "rust-target", entryType: "dir", markers: ["Cargo.toml"], relativePaths: ["target"] },
  {
    kind: "gradle-build",
    entryType: "dir",
    markers: [
      "build.gradle",
      "build.gradle.kts",
      "settings.gradle",
      "settings.gradle.kts",
      "gradlew",
    ],
    relativePaths: [".gradle", "build", "app/build"],
  },
  {
    kind: "gradle-build",
    entryType: "dir",
    markers: [
      "android/build.gradle",
      "android/build.gradle.kts",
      "android/settings.gradle",
      "android/settings.gradle.kts",
      "android/gradlew",
    ],
    relativePaths: ["android/.gradle", "android/build", "android/app/build"],
  },
  { kind: "swift-build", entryType: "dir", markers: ["Package.swift"], relativePaths: [".build"] },
  {
    kind: "zig-cache",
    entryType: "dir",
    markers: ["build.zig"],
    relativePaths: [".zig-cache", "zig-cache", "zig-out"],
  },
  {
    kind: "cmake-build",
    entryType: "dir",
    markers: ["CMakeLists.txt"],
    relativePaths: ["cmake-build-debug", "cmake-build-release", "cmake-build-relwithdebinfo"],
  },
];

const CHROMIUM_DISK_CACHE_SUBDIRS = [
  "Cache",
  "Code Cache",
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
] as const;

const ROTATED_LOG_RE = /\.(?:log|ndjson)\.\d+$|\.heapsnapshot$/i;
const USAGE_SCAN_CACHE_RE = /^usage-[a-z0-9-]+-cache-v\d+\.json$/i;
const TSBUILDINFO_RE = /\.tsbuildinfo$/i;

interface MeasuredPath {
  readonly bytes: number;
  readonly itemCount: number;
  readonly lastModifiedMs: number | null;
  readonly measuredAt: number;
}

const cacheSizeMemo = new Map<string, MeasuredPath>();

export function invalidateCacheSizeCache(targetPath?: string) {
  if (targetPath === undefined) {
    cacheSizeMemo.clear();
    return;
  }
  const normalized = NodePath.resolve(targetPath);
  for (const key of cacheSizeMemo.keys()) {
    if (
      key === normalized ||
      key.startsWith(`${normalized}${NodePath.sep}`) ||
      normalized.startsWith(`${key}${NodePath.sep}`)
    ) {
      cacheSizeMemo.delete(key);
    }
  }
}

class CacheMeasureError extends Schema.TaggedError<CacheMeasureError>()("CacheMeasureError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to measure cache path.";
  }
}

async function statRealNonSymlink(target: string) {
  try {
    const stat = await NodeFSP.lstat(target);
    if (stat.isSymbolicLink()) return null;
    return stat;
  } catch {
    return null;
  }
}

async function measurePathAsync(
  target: string,
  skipChildName?: (name: string) => boolean,
): Promise<{
  readonly bytes: number;
  readonly itemCount: number;
  readonly lastModifiedMs: number | null;
} | null> {
  const rootStat = await statRealNonSymlink(target);
  if (rootStat === null) return null;

  if (rootStat.isFile()) {
    const bytes =
      rootStat.nlink === 1 ? (rootStat.blocks > 0 ? rootStat.blocks * 512 : rootStat.size) : 0;
    return {
      bytes: Math.max(bytes, rootStat.size > 0 ? bytes : 0),
      itemCount: 1,
      lastModifiedMs: Number.isFinite(rootStat.mtimeMs) ? rootStat.mtimeMs : null,
    };
  }

  if (!rootStat.isDirectory()) return null;

  let totalBytes = 0;
  let itemCount = 0;
  let visited = 0;
  let latestMtime = Number.isFinite(rootStat.mtimeMs) ? rootStat.mtimeMs : 0;
  const dirs: Array<{ readonly dir: string; readonly isRoot: boolean }> = [
    { dir: target, isRoot: true },
  ];

  while (dirs.length > 0 && visited < CACHE_SIZE_ENTRY_LIMIT) {
    const batch = dirs.splice(0, CACHE_SIZE_DIR_CONCURRENCY);
    await Promise.all(
      batch.map(async ({ dir, isRoot }) => {
        let entries;
        try {
          entries = await NodeFSP.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        const files: string[] = [];
        for (const entry of entries) {
          if (++visited > CACHE_SIZE_ENTRY_LIMIT) break;
          if (entry.isSymbolicLink()) continue;
          if (isRoot && skipChildName && skipChildName(entry.name)) continue;
          const full = `${dir}${NodePath.sep}${entry.name}`;
          if (entry.isDirectory()) {
            dirs.push({ dir: full, isRoot: false });
          } else if (entry.isFile()) {
            files.push(full);
          }
        }
        for (let i = 0; i < files.length; i += CACHE_SIZE_STAT_BATCH) {
          const stats = await Promise.all(
            files
              .slice(i, i + CACHE_SIZE_STAT_BATCH)
              .map((file) => NodeFSP.lstat(file).catch(() => null)),
          );
          for (const stat of stats) {
            if (stat === null || stat.isSymbolicLink()) continue;
            itemCount++;
            if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;
            if (stat.nlink === 1) {
              totalBytes += stat.blocks > 0 ? stat.blocks * 512 : stat.size;
            }
          }
        }
      }),
    );
  }

  return {
    bytes: totalBytes,
    itemCount,
    lastModifiedMs: latestMtime > 0 ? latestMtime : null,
  };
}

const measureCacheTarget = Effect.fn("ForkRuntimeCache.measureTarget")(function* (
  targetPath: string,
  forceRefresh: boolean,
  skipChildName?: (name: string) => boolean,
) {
  const now = yield* Clock.currentTimeMillis;
  const key = NodePath.resolve(targetPath);
  const cached = cacheSizeMemo.get(key);
  if (!forceRefresh && cached !== undefined && now - cached.measuredAt < CACHE_SIZE_TTL_MS) {
    return cached;
  }
  const measured = yield* Effect.tryPromise({
    try: () => measurePathAsync(key, skipChildName),
    catch: (cause) => new CacheMeasureError({ cause }),
  }).pipe(Effect.orElseSucceed(() => null));
  if (measured === null) {
    cacheSizeMemo.delete(key);
    return null;
  }
  const entry: MeasuredPath = { ...measured, measuredAt: now };
  cacheSizeMemo.set(key, entry);
  return entry;
});

function toIsoOrNull(ms: number | null): IsoDateTime | null {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return null;
  return IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));
}

function formatAggregatedDisplayPath(
  paths: ReadonlyArray<string>,
  baseDir: string | null,
  prefixLabel: string | null,
): string {
  const first = paths[0] ?? "";
  const rel =
    baseDir !== null ? NodePath.relative(baseDir, first) || NodePath.basename(first) : first;
  const normalized = rel.replaceAll("\\", "/");
  const titled = prefixLabel ? `${prefixLabel}/${normalized}` : normalized;
  return paths.length > 1 ? `${titled} (+${paths.length - 1})` : titled;
}

interface PackageRootWithEntries {
  readonly root: string;
  readonly entries: ReadonlyMap<string, NodeFS.Dirent>;
}

async function readDirentMapAsync(dirPath: string): Promise<Map<string, NodeFS.Dirent>> {
  const entries = await NodeFSP.readdir(dirPath, { withFileTypes: true }).catch(
    () => [] as NodeFS.Dirent[],
  );
  const map = new Map<string, NodeFS.Dirent>();
  for (const entry of entries) {
    map.set(entry.name, entry);
  }
  return map;
}

async function collectWorkspacePackageRootsAsync(input: {
  readonly workspacePath: string;
  readonly workspaceKey: string;
  readonly allRegisteredWorkspaceKeys: ReadonlySet<string>;
  readonly normalizeKey: (target: string) => string;
}): Promise<PackageRootWithEntries[]> {
  const topMap = await readDirentMapAsync(input.workspacePath);
  const roots: PackageRootWithEntries[] = [{ root: input.workspacePath, entries: topMap }];
  const seen = new Set<string>([input.normalizeKey(input.workspacePath)]);

  const isIndependentRegisteredChild = async (candidate: string) => {
    const resolved = await NodeFSP.realpath(candidate).catch(() => NodePath.resolve(candidate));
    const key = input.normalizeKey(resolved);
    return key !== input.workspaceKey && input.allRegisteredWorkspaceKeys.has(key);
  };

  const pushRoot = async (candidate: string): Promise<Map<string, NodeFS.Dirent> | null> => {
    if (roots.length >= MAX_PACKAGE_ROOTS_PER_WORKSPACE) return null;
    const key = input.normalizeKey(candidate);
    if (seen.has(key)) return null;
    if (await isIndependentRegisteredChild(candidate)) return null;
    seen.add(key);
    const entries = await readDirentMapAsync(candidate);
    roots.push({ root: NodePath.resolve(candidate), entries });
    return entries;
  };

  const containerCandidates: Array<{
    readonly path: string;
    readonly entries: Map<string, NodeFS.Dirent>;
  }> = [];
  for (const entry of topMap.values()) {
    if (roots.length >= MAX_PACKAGE_ROOTS_PER_WORKSPACE) break;
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".") || SKIPPED_TOP_LEVEL_DIRS.has(entry.name)) continue;
    const childPath = NodePath.join(input.workspacePath, entry.name);
    const entries = await pushRoot(childPath);
    if (entries !== null && MONOREPO_CONTAINER_DIRS.has(entry.name)) {
      containerCandidates.push({ path: childPath, entries });
    }
  }

  for (const container of containerCandidates) {
    if (roots.length >= MAX_PACKAGE_ROOTS_PER_WORKSPACE) break;
    for (const sub of container.entries.values()) {
      if (roots.length >= MAX_PACKAGE_ROOTS_PER_WORKSPACE) break;
      if (!sub.isDirectory() || sub.isSymbolicLink()) continue;
      if (sub.name.startsWith(".") || SKIPPED_TOP_LEVEL_DIRS.has(sub.name)) continue;
      await pushRoot(NodePath.join(container.path, sub.name));
    }
  }

  return roots;
}

interface WorkspaceCandidate {
  readonly kind: ForkRuntimeCacheKind;
  readonly safety: ForkRuntimeCacheSafety;
  readonly absolutePath: string;
  readonly relativePath: string;
}

async function discoverWorkspaceCandidatesAsync(input: {
  readonly workspacePath: string;
  readonly workspaceKey: string;
  readonly allRegisteredWorkspaceKeys: ReadonlySet<string>;
  readonly normalizeKey: (target: string) => string;
}): Promise<WorkspaceCandidate[]> {
  const packageRoots = await collectWorkspacePackageRootsAsync(input);
  const found: WorkspaceCandidate[] = [];
  const seenPaths = new Set<string>();

  const matchesType = (
    stat: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean },
    entryType: WorkspaceRuleEntryType,
  ) => !stat.isSymbolicLink() && (entryType === "dir" ? stat.isDirectory() : stat.isFile());

  const recordCandidate = (
    kind: ForkRuntimeCacheKind,
    safety: ForkRuntimeCacheSafety,
    candidatePath: string,
  ) => {
    const resolved = NodePath.resolve(candidatePath);
    if (seenPaths.has(resolved)) return;
    const relativePath = NodePath.relative(input.workspacePath, resolved).replaceAll("\\", "/");
    if (!relativePath || relativePath.startsWith("..")) return;
    seenPaths.add(resolved);
    found.push({ kind, safety, absolutePath: resolved, relativePath });
  };

  const probeRelativePath = async (
    pkg: PackageRootWithEntries,
    rel: string,
    entryType: WorkspaceRuleEntryType,
    kind: ForkRuntimeCacheKind,
    safety: ForkRuntimeCacheSafety,
  ) => {
    const slash = rel.indexOf("/");
    if (slash === -1) {
      const direct = pkg.entries.get(rel);
      if (direct !== undefined && matchesType(direct, entryType)) {
        recordCandidate(kind, safety, NodePath.join(pkg.root, rel));
      }
      return;
    }
    const firstSegment = rel.slice(0, slash);
    const parentDirent = pkg.entries.get(firstSegment);
    if (
      parentDirent === undefined ||
      parentDirent.isSymbolicLink() ||
      !parentDirent.isDirectory()
    ) {
      return;
    }
    const candidatePath = NodePath.join(pkg.root, rel);
    const stat = await statRealNonSymlink(candidatePath);
    if (stat !== null && matchesType(stat, entryType)) {
      recordCandidate(kind, safety, candidatePath);
    }
  };

  const hasAnyMarker = async (
    pkg: PackageRootWithEntries,
    markers: ReadonlyArray<string>,
  ): Promise<boolean> => {
    for (const marker of markers) {
      const slash = marker.indexOf("/");
      if (slash === -1) {
        const direct = pkg.entries.get(marker);
        if (direct !== undefined && !direct.isSymbolicLink()) return true;
        continue;
      }
      const firstSegment = marker.slice(0, slash);
      const parentDirent = pkg.entries.get(firstSegment);
      if (
        parentDirent === undefined ||
        parentDirent.isSymbolicLink() ||
        !parentDirent.isDirectory()
      ) {
        continue;
      }
      if ((await statRealNonSymlink(NodePath.join(pkg.root, marker))) !== null) {
        return true;
      }
    }
    return false;
  };

  for (const pkg of packageRoots) {
    for (const rule of WORKSPACE_SAFE_RULES) {
      if (rule.markers !== undefined && !(await hasAnyMarker(pkg, rule.markers))) {
        continue;
      }
      for (const rel of rule.relativePaths) {
        await probeRelativePath(pkg, rel, rule.entryType, rule.kind, "safe");
      }
    }

    for (const entry of pkg.entries.values()) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      if (!TSBUILDINFO_RE.test(entry.name)) continue;
      recordCandidate("tsbuildinfo", "safe", NodePath.join(pkg.root, entry.name));
    }

    for (const rule of WORKSPACE_CAUTION_RULES) {
      if (!(await hasAnyMarker(pkg, rule.markers))) continue;
      for (const rel of rule.relativePaths) {
        await probeRelativePath(pkg, rel, rule.entryType, rule.kind, "caution");
      }
    }
  }

  return found;
}

const filterGitTrackedCandidates = Effect.fn("ForkRuntimeCache.filterGitTracked")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  workspacePath: string,
  candidates: ReadonlyArray<WorkspaceCandidate>,
) {
  if (candidates.length === 0) return candidates;
  const lsRes = yield* git
    .execute({
      operation: "ForkRuntimeCache.lsTrackedFiles",
      cwd: workspacePath,
      args: ["ls-files", "-z", "--", ...candidates.map((c) => c.relativePath)],
      allowNonZeroExit: true,
      appendTruncationMarker: true,
      timeoutMs: GIT_TRACKED_TIMEOUT_MS,
      maxOutputBytes: 4 * 1024 * 1024,
    })
    .pipe(Effect.orElseSucceed(() => null));

  // Fail closed when git cannot confirm tracked status (timeout, truncation, index lock, etc.).
  if (lsRes === null || lsRes.stdoutTruncated) {
    return [] as ReadonlyArray<WorkspaceCandidate>;
  }
  if (lsRes.exitCode !== 0) {
    return isNonRepositoryGitStderr(lsRes.stderr)
      ? candidates
      : ([] as ReadonlyArray<WorkspaceCandidate>);
  }
  if (lsRes.stdout.length === 0) {
    return candidates;
  }

  const trackedFiles = lsRes.stdout.split("\0").filter(Boolean);
  if (trackedFiles.length === 0) return candidates;

  return candidates.filter(
    (candidate) =>
      !trackedFiles.some(
        (tracked) =>
          tracked === candidate.relativePath || tracked.startsWith(`${candidate.relativePath}/`),
      ),
  );
});

async function discoverWorktreeCheckoutCacheEntriesAsync(cacheDir: string): Promise<string[]> {
  const rootStat = await statRealNonSymlink(cacheDir);
  if (rootStat === null || !rootStat.isDirectory()) return [];
  const buckets = await NodeFSP.readdir(cacheDir, { withFileTypes: true }).catch(
    () => [] as NodeFS.Dirent[],
  );
  const targets: string[] = [];
  for (const bucket of buckets) {
    if (bucket.isSymbolicLink()) continue;
    if (bucket.name.startsWith(".staging-") || bucket.name.includes(".trash-")) continue;
    const bucketPath = NodePath.join(cacheDir, bucket.name);
    if (!bucket.isDirectory()) {
      targets.push(bucketPath);
      continue;
    }
    const entries = await NodeFSP.readdir(bucketPath, { withFileTypes: true }).catch(
      () => [] as NodeFS.Dirent[],
    );
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".staging-") || entry.name.includes(".trash-")) continue;
      targets.push(NodePath.join(bucketPath, entry.name));
    }
  }
  return targets;
}

async function collectMatchingFilesAsync(input: {
  readonly rootDir: string;
  readonly maxDepth: number;
  readonly predicate: (name: string, mtimeMs: number) => boolean;
}): Promise<{
  readonly files: string[];
  readonly bytes: number;
  readonly lastModifiedMs: number | null;
}> {
  const rootStat = await statRealNonSymlink(input.rootDir);
  if (rootStat === null || !rootStat.isDirectory()) {
    return { files: [], bytes: 0, lastModifiedMs: null };
  }

  const files: string[] = [];
  let bytes = 0;
  let latestMtime = 0;
  const queue: Array<{ readonly dir: string; readonly depth: number }> = [
    { dir: input.rootDir, depth: 0 },
  ];

  while (queue.length > 0 && files.length < CACHE_SIZE_ENTRY_LIMIT) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await NodeFSP.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = NodePath.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < input.maxDepth) {
          queue.push({ dir: full, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = await statRealNonSymlink(full);
      if (stat === null || !stat.isFile()) continue;
      if (!input.predicate(entry.name, stat.mtimeMs)) continue;
      const fileBytes = stat.nlink === 1 ? (stat.blocks > 0 ? stat.blocks * 512 : stat.size) : 0;
      files.push(full);
      bytes += fileBytes;
      if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;
    }
  }

  return { files, bytes, lastModifiedMs: latestMtime > 0 ? latestMtime : null };
}

async function discoverChromiumDiskCacheDirsAsync(serverBrowserDir: string): Promise<string[]> {
  const profilesDir = NodePath.join(serverBrowserDir, "profiles");
  const rootStat = await statRealNonSymlink(profilesDir);
  if (rootStat === null || !rootStat.isDirectory()) return [];

  let profiles;
  try {
    profiles = await NodeFSP.readdir(profilesDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const found: string[] = [];
  for (const profile of profiles) {
    if (!profile.isDirectory() || profile.isSymbolicLink()) continue;
    const profilePath = NodePath.join(profilesDir, profile.name);
    const bases = [profilePath, NodePath.join(profilePath, "Default")];
    for (const base of bases) {
      for (const subdir of CHROMIUM_DISK_CACHE_SUBDIRS) {
        const candidate = NodePath.join(base, subdir);
        const stat = await statRealNonSymlink(candidate);
        if (stat !== null && stat.isDirectory()) {
          found.push(candidate);
        }
      }
    }
  }
  return found;
}

function resolveCliCompileCacheDir(input: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string {
  const cacheRoot =
    input.env.XDG_CACHE_HOME ||
    (input.platform === "linux" ? NodePath.join(input.home, ".cache") : NodeOS.tmpdir());
  return NodePath.join(cacheRoot, "t3code", "compile-cache");
}

function buildToolchainDefinitions(input: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): ReadonlyArray<{
  readonly kind: ForkRuntimeCacheKind;
  readonly paths: ReadonlyArray<string>;
  readonly cleanMode: CacheCleanMode;
  readonly activeBrowserEngines?: ReadonlyArray<ForkRuntimeHeadlessBrowserEntry["engine"]>;
}> {
  const xdgCache = input.env.XDG_CACHE_HOME || NodePath.join(input.home, ".cache");
  const macCaches = NodePath.join(input.home, "Library", "Caches");
  const localAppData = input.env.LOCALAPPDATA || NodePath.join(input.home, "AppData", "Local");
  const isMac = input.platform === "darwin";
  const isWin = input.platform === "win32";

  const platformCachePaths = (macName: string, linuxName: string, winSubpath?: string) => {
    if (isMac) return [NodePath.join(macCaches, macName)];
    if (isWin && winSubpath) return [NodePath.join(localAppData, winSubpath)];
    return [NodePath.join(xdgCache, linuxName)];
  };

  const defs: Array<{
    readonly kind: ForkRuntimeCacheKind;
    readonly paths: ReadonlyArray<string>;
    readonly cleanMode: CacheCleanMode;
    readonly activeBrowserEngines?: ReadonlyArray<ForkRuntimeHeadlessBrowserEntry["engine"]>;
  }> = [
    {
      kind: "t3-native-clients-cache",
      paths: [NodePath.join(xdgCache, "t3code", "native-clients")],
      cleanMode: "clear-children",
    },
    {
      kind: "vite-plus-cache",
      paths: [NodePath.join(xdgCache, "vite-plus")],
      cleanMode: "clear-children",
    },
    {
      kind: "pnpm-cache",
      paths: platformCachePaths("pnpm", "pnpm", "pnpm-cache"),
      cleanMode: "clear-children",
    },
    {
      kind: "npm-cache",
      paths: [NodePath.join(input.home, ".npm", "_cacache")],
      cleanMode: "clear-children",
    },
    {
      kind: "yarn-cache",
      paths: platformCachePaths("Yarn", "yarn", "Yarn/Cache"),
      cleanMode: "clear-children",
    },
    {
      kind: "bun-cache",
      paths: [NodePath.join(input.home, ".bun", "install", "cache")],
      cleanMode: "clear-children",
    },
    {
      kind: "uv-cache",
      paths: isMac
        ? [NodePath.join(macCaches, "uv"), NodePath.join(xdgCache, "uv")]
        : platformCachePaths("uv", "uv", "uv/cache"),
      cleanMode: "clear-children",
    },
    {
      kind: "pip-cache",
      paths: platformCachePaths("pip", "pip", "pip/Cache"),
      cleanMode: "clear-children",
    },
    {
      kind: "go-build-cache",
      paths: platformCachePaths("go-build", "go-build", "go-build"),
      cleanMode: "clear-children",
    },
    {
      kind: "gradle-global-cache",
      paths: [NodePath.join(input.home, ".gradle", "caches")],
      cleanMode: "clear-children",
    },
    {
      kind: "electron-cache",
      paths: isMac
        ? [NodePath.join(macCaches, "electron"), NodePath.join(macCaches, "electron-builder")]
        : [NodePath.join(xdgCache, "electron"), NodePath.join(xdgCache, "electron-builder")],
      cleanMode: "clear-children",
    },
    {
      kind: "playwright-cache",
      paths: platformCachePaths("ms-playwright", "ms-playwright", "ms-playwright"),
      cleanMode: "clear-children",
      activeBrowserEngines: ["playwright", "vitest"],
    },
    {
      kind: "puppeteer-cache",
      paths: [NodePath.join(xdgCache, "puppeteer")],
      cleanMode: "clear-children",
      activeBrowserEngines: ["puppeteer"],
    },
  ];

  if (isMac) {
    defs.push({
      kind: "xcode-derived-data",
      paths: [NodePath.join(input.home, "Library", "Developer", "Xcode", "DerivedData")],
      cleanMode: "clear-children",
    });
  }

  return defs;
}

export const scanRuntimeCaches = Effect.fn("ForkRuntimeCache.scanRuntimeCaches")(function* (
  options: ScanRuntimeCachesOptions,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const nowMs = yield* Clock.currentTimeMillis;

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

  const homeKey = yield* realKey(home);
  const isSameOrWithin = (parentKey: string, childKey: string) =>
    childKey === parentKey ||
    (childKey.length > parentKey.length &&
      childKey.startsWith(parentKey) &&
      (parentKey.endsWith(path.sep) ||
        childKey[parentKey.length] === path.sep ||
        childKey[parentKey.length] === "/"));
  const isActivePath = (targetKey: string) => {
    for (const activeKey of options.activeWorkspaceKeys) {
      if (activeKey === homeKey || activeKey === pathKey(path.parse(activeKey).root)) continue;
      if (isSameOrWithin(activeKey, targetKey) || isSameOrWithin(targetKey, activeKey)) {
        return true;
      }
    }
    for (const termKey of options.activeTerminalKeys ?? []) {
      if (isSameOrWithin(targetKey, termKey)) {
        return true;
      }
    }
    return false;
  };

  const allRegisteredWorkspaceKeys = new Set<string>();
  for (const project of options.projects) {
    for (const workspacePath of project.workspacePaths) {
      allRegisteredWorkspaceKeys.add(yield* realKey(workspacePath));
    }
  }

  const records: ScannedCacheRecord[] = [];
  const seenWorkspaceKeys = new Set<string>();
  const claimedPhysicalPaths = new Set<string>();

  // 1. Scan workspace build & tool caches across registered projects.
  for (const project of options.projects) {
    const repoKey = yield* realKey(project.repositoryPath);
    for (const workspacePath of project.workspacePaths) {
      const wsKey = yield* realKey(workspacePath);
      if (seenWorkspaceKeys.has(wsKey)) continue;
      seenWorkspaceKeys.add(wsKey);

      // Never treat home or filesystem root as a generic project workspace for cache scanning.
      if (wsKey === homeKey || wsKey === pathKey(path.parse(workspacePath).root)) {
        continue;
      }

      const exists = yield* fs.exists(workspacePath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) continue;

      const rawCandidates = yield* Effect.tryPromise({
        try: () =>
          discoverWorkspaceCandidatesAsync({
            workspacePath,
            workspaceKey: wsKey,
            allRegisteredWorkspaceKeys,
            normalizeKey: pathKey,
          }),
        catch: (cause) => new CacheMeasureError({ cause }),
      }).pipe(Effect.orElseSucceed(() => [] as WorkspaceCandidate[]));

      const untracked = yield* filterGitTrackedCandidates(git, workspacePath, rawCandidates);
      if (untracked.length === 0) continue;

      const isMainRepo = wsKey === repoKey;
      const wtPrefix = isMainRepo ? null : path.basename(workspacePath);

      const grouped = new Map<
        ForkRuntimeCacheKind,
        { readonly safety: ForkRuntimeCacheSafety; readonly items: WorkspaceCandidate[] }
      >();
      for (const candidate of untracked) {
        const physicalKey = yield* realKey(candidate.absolutePath);
        if (claimedPhysicalPaths.has(physicalKey)) continue;
        claimedPhysicalPaths.add(physicalKey);
        let bucket = grouped.get(candidate.kind);
        if (!bucket) {
          bucket = { safety: candidate.safety, items: [] };
          grouped.set(candidate.kind, bucket);
        }
        bucket.items.push(candidate);
      }

      const workspaceActive = isActivePath(wsKey);

      for (const [kind, bucket] of grouped.entries()) {
        let totalBytes = 0;
        let totalItems = 0;
        let latestMtime: number | null = null;
        let anyPathActive = workspaceActive;
        const presentPaths: string[] = [];

        for (const item of bucket.items) {
          const measured = yield* measureCacheTarget(item.absolutePath, options.forceRefresh);
          if (measured === null || measured.bytes <= 0 || measured.itemCount <= 0) continue;
          if (!anyPathActive && isActivePath(yield* realKey(item.absolutePath))) {
            anyPathActive = true;
          }
          presentPaths.push(item.absolutePath);
          totalBytes += measured.bytes;
          totalItems += measured.itemCount;
          if (
            measured.lastModifiedMs !== null &&
            (latestMtime === null || measured.lastModifiedMs > latestMtime)
          ) {
            latestMtime = measured.lastModifiedMs;
          }
        }

        if (presentPaths.length === 0 || totalBytes <= 0) continue;

        const status: ForkRuntimeCacheStatus = anyPathActive ? "protected" : bucket.safety;
        const lockReason: ForkRuntimeCacheLockReason | null = anyPathActive
          ? "active-workspace"
          : null;

        records.push({
          entry: {
            id: `ws:${wsKey}:${kind}`,
            scope: "workspace",
            kind,
            projectId: project.projectId,
            projectName: project.projectName,
            repositoryPath: project.repositoryPath,
            workspacePath,
            displayPath: formatAggregatedDisplayPath(presentPaths, workspacePath, wtPrefix),
            paths: presentPaths,
            itemCount: presentPaths.length > 1 ? presentPaths.length : totalItems,
            bytes: totalBytes,
            lastModifiedAt: toIsoOrNull(latestMtime),
            safety: bucket.safety,
            status,
            lockReason,
          },
          cleanMode: "remove-targets",
          containmentRoot: workspacePath,
        });
      }
    }
  }

  // 2. Scan T3 Extend runtime caches & leftovers (strictly inside ServerConfig-owned paths).
  const hasRunningPreviewBrowser = options.headlessBrowsers.some(
    (browser) => browser.engine === "t3-preview",
  );
  const artifactGraceMs = options.artifactGraceMs ?? DEFAULT_ARTIFACT_GRACE_MS;
  const providerTempGraceMs = options.providerTempGraceMs ?? DEFAULT_PROVIDER_TEMP_GRACE_MS;

  // 2a. Rotated logs & heap snapshots (never touch active current log files).
  if (config.logsDir) {
    const rotated = yield* Effect.tryPromise({
      try: () =>
        collectMatchingFilesAsync({
          rootDir: config.logsDir,
          maxDepth: 3,
          predicate: (name) => ROTATED_LOG_RE.test(name),
        }),
      catch: (cause) => new CacheMeasureError({ cause }),
    }).pipe(Effect.orElseSucceed(() => ({ files: [], bytes: 0, lastModifiedMs: null })));

    if (rotated.files.length > 0 && rotated.bytes > 0) {
      records.push({
        entry: {
          id: "runtime:t3-rotated-logs",
          scope: "t3-runtime",
          kind: "t3-rotated-logs",
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath: config.logsDir,
          paths: rotated.files,
          itemCount: rotated.files.length,
          bytes: rotated.bytes,
          lastModifiedAt: toIsoOrNull(rotated.lastModifiedMs),
          safety: "safe",
          status: "safe",
          lockReason: null,
        },
        cleanMode: "remove-targets",
        containmentRoot: config.logsDir,
      });
    }
  }

  // 2b. Browser screenshots & capture artifacts older than grace window.
  if (config.browserArtifactsDir) {
    const cutoff = nowMs - artifactGraceMs;
    const artifacts = yield* Effect.tryPromise({
      try: () =>
        collectMatchingFilesAsync({
          rootDir: config.browserArtifactsDir,
          maxDepth: 2,
          predicate: (_name, mtimeMs) => mtimeMs <= cutoff,
        }),
      catch: (cause) => new CacheMeasureError({ cause }),
    }).pipe(Effect.orElseSucceed(() => ({ files: [], bytes: 0, lastModifiedMs: null })));

    if (artifacts.files.length > 0 && artifacts.bytes > 0) {
      records.push({
        entry: {
          id: "runtime:t3-browser-artifacts",
          scope: "t3-runtime",
          kind: "t3-browser-artifacts",
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath: config.browserArtifactsDir,
          paths: artifacts.files,
          itemCount: artifacts.files.length,
          bytes: artifacts.bytes,
          lastModifiedAt: toIsoOrNull(artifacts.lastModifiedMs),
          safety: "safe",
          status: "safe",
          lockReason: null,
        },
        cleanMode: "remove-targets",
        containmentRoot: config.browserArtifactsDir,
      });
    }
  }

  // 2c. Worktree APFS checkout clone cache (`<cacheDir>/<repositoryKey>/<tree>-<fp>`, never touches `.staging-*`).
  if (config.worktreeCheckoutCacheDir) {
    const checkoutEntries = yield* Effect.tryPromise({
      try: () => discoverWorktreeCheckoutCacheEntriesAsync(config.worktreeCheckoutCacheDir),
      catch: (cause) => new CacheMeasureError({ cause }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));

    let totalBytes = 0;
    let totalItems = 0;
    let latestMtime: number | null = null;
    const presentEntries: string[] = [];
    for (const target of checkoutEntries) {
      const measured = yield* measureCacheTarget(target, options.forceRefresh);
      if (measured === null || measured.bytes <= 0 || measured.itemCount <= 0) continue;
      presentEntries.push(target);
      totalBytes += measured.bytes;
      totalItems += measured.itemCount;
      if (
        measured.lastModifiedMs !== null &&
        (latestMtime === null || measured.lastModifiedMs > latestMtime)
      ) {
        latestMtime = measured.lastModifiedMs;
      }
    }

    if (presentEntries.length > 0 && totalBytes > 0) {
      records.push({
        entry: {
          id: "runtime:t3-worktree-checkout-cache",
          scope: "t3-runtime",
          kind: "t3-worktree-checkout-cache",
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath: config.worktreeCheckoutCacheDir,
          paths: presentEntries,
          itemCount: totalItems,
          bytes: totalBytes,
          lastModifiedAt: toIsoOrNull(latestMtime),
          safety: "safe",
          status: "safe",
          lockReason: null,
        },
        cleanMode: "remove-targets",
        containmentRoot: config.worktreeCheckoutCacheDir,
      });
    }
  }

  // 2d. Usage scan cache files (`usage-*-cache-v*.json`, never credentials or SQLite DB).
  if (config.stateDir) {
    const usageCaches = yield* Effect.tryPromise({
      try: () =>
        collectMatchingFilesAsync({
          rootDir: config.stateDir,
          maxDepth: 0,
          predicate: (name) => USAGE_SCAN_CACHE_RE.test(name),
        }),
      catch: (cause) => new CacheMeasureError({ cause }),
    }).pipe(Effect.orElseSucceed(() => ({ files: [], bytes: 0, lastModifiedMs: null })));

    if (usageCaches.files.length > 0 && usageCaches.bytes > 0) {
      records.push({
        entry: {
          id: "runtime:t3-usage-cache",
          scope: "t3-runtime",
          kind: "t3-usage-cache",
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath: config.stateDir,
          paths: usageCaches.files,
          itemCount: usageCaches.files.length,
          bytes: usageCaches.bytes,
          lastModifiedAt: toIsoOrNull(usageCaches.lastModifiedMs),
          safety: "safe",
          status: "safe",
          lockReason: null,
        },
        cleanMode: "remove-targets",
        containmentRoot: config.stateDir,
      });
    }

    // 2e. Server-browser Chromium HTTP/GPU disk caches only (preserves Cookies & login state).
    const serverBrowserDir = path.join(config.stateDir, "server-browser");
    const browserCacheDirs = yield* Effect.tryPromise({
      try: () => discoverChromiumDiskCacheDirsAsync(serverBrowserDir),
      catch: (cause) => new CacheMeasureError({ cause }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));

    if (browserCacheDirs.length > 0) {
      let bytes = 0;
      let items = 0;
      let latestMtime: number | null = null;
      const nonEmptyDirs: string[] = [];
      for (const dir of browserCacheDirs) {
        const measured = yield* measureCacheTarget(dir, options.forceRefresh);
        if (measured === null || measured.bytes <= 0 || measured.itemCount <= 0) continue;
        nonEmptyDirs.push(dir);
        bytes += measured.bytes;
        items += measured.itemCount;
        if (
          measured.lastModifiedMs !== null &&
          (latestMtime === null || measured.lastModifiedMs > latestMtime)
        ) {
          latestMtime = measured.lastModifiedMs;
        }
      }
      if (nonEmptyDirs.length > 0 && bytes > 0) {
        records.push({
          entry: {
            id: "runtime:t3-server-browser-cache",
            scope: "t3-runtime",
            kind: "t3-server-browser-cache",
            projectId: null,
            projectName: null,
            repositoryPath: null,
            workspacePath: null,
            displayPath: path.join(serverBrowserDir, "profiles"),
            paths: nonEmptyDirs,
            itemCount: items,
            bytes,
            lastModifiedAt: toIsoOrNull(latestMtime),
            safety: "safe",
            status: hasRunningPreviewBrowser ? "protected" : "safe",
            lockReason: hasRunningPreviewBrowser ? "active-browser" : null,
          },
          cleanMode: "remove-targets",
          containmentRoot: serverBrowserDir,
        });
      }
    }

    // 2f. Stale Antigravity isolated temp dirs (never touches conversations, brain, or accounts).
    const agyTmpDir = path.join(config.stateDir, "antigravity-tmp");
    const agyTmpEntries = yield* Effect.tryPromise({
      try: async () => {
        const stat = await statRealNonSymlink(agyTmpDir);
        if (stat === null || !stat.isDirectory()) return [] as string[];
        const entries = await NodeFSP.readdir(agyTmpDir, { withFileTypes: true });
        const stale: string[] = [];
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const full = NodePath.join(agyTmpDir, entry.name);
          const childStat = await statRealNonSymlink(full);
          if (childStat !== null && childStat.mtimeMs <= nowMs - providerTempGraceMs) {
            stale.push(full);
          }
        }
        return stale;
      },
      catch: (cause) => new CacheMeasureError({ cause }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));

    if (agyTmpEntries.length > 0) {
      let bytes = 0;
      let items = 0;
      let latestMtime: number | null = null;
      const present: string[] = [];
      for (const target of agyTmpEntries) {
        const measured = yield* measureCacheTarget(target, options.forceRefresh);
        if (measured === null || measured.bytes <= 0 || measured.itemCount <= 0) continue;
        present.push(target);
        bytes += measured.bytes;
        items += measured.itemCount;
        if (
          measured.lastModifiedMs !== null &&
          (latestMtime === null || measured.lastModifiedMs > latestMtime)
        ) {
          latestMtime = measured.lastModifiedMs;
        }
      }
      if (present.length > 0 && bytes > 0) {
        const hasAnyActiveWorkspace = options.activeWorkspaceKeys.size > 0;
        records.push({
          entry: {
            id: "runtime:t3-provider-temp",
            scope: "t3-runtime",
            kind: "t3-provider-temp",
            projectId: null,
            projectName: null,
            repositoryPath: null,
            workspacePath: null,
            displayPath: agyTmpDir,
            paths: present,
            itemCount: items,
            bytes,
            lastModifiedAt: toIsoOrNull(latestMtime),
            safety: "safe",
            status: hasAnyActiveWorkspace ? "protected" : "safe",
            lockReason: hasAnyActiveWorkspace ? "active-process" : null,
          },
          cleanMode: "remove-targets",
          containmentRoot: agyTmpDir,
        });
      }
    }
  }

  // 2g. T3 auxiliary caches (PR metadata cache & native app icons; keeps provider probe snapshots).
  if (config.providerStatusCacheDir) {
    const auxDirs = [
      path.join(config.providerStatusCacheDir, "pull-requests"),
      path.join(config.providerStatusCacheDir, "native-app-icons"),
    ];
    let bytes = 0;
    let items = 0;
    let latestMtime: number | null = null;
    const presentDirs: string[] = [];
    for (const dir of auxDirs) {
      const measured = yield* measureCacheTarget(dir, options.forceRefresh);
      if (measured === null || measured.bytes <= 0 || measured.itemCount <= 0) continue;
      presentDirs.push(dir);
      bytes += measured.bytes;
      items += measured.itemCount;
      if (
        measured.lastModifiedMs !== null &&
        (latestMtime === null || measured.lastModifiedMs > latestMtime)
      ) {
        latestMtime = measured.lastModifiedMs;
      }
    }
    if (presentDirs.length > 0 && bytes > 0) {
      records.push({
        entry: {
          id: "runtime:t3-aux-cache",
          scope: "t3-runtime",
          kind: "t3-aux-cache",
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath: config.providerStatusCacheDir,
          paths: presentDirs,
          itemCount: items,
          bytes,
          lastModifiedAt: toIsoOrNull(latestMtime),
          safety: "safe",
          status: "safe",
          lockReason: null,
        },
        cleanMode: "clear-children",
        containmentRoot: config.providerStatusCacheDir,
      });
    }
  }

  // 2h. Node V8 compile cache for the CLI runtime.
  if (options.includeCompileCache !== false) {
    const compileCacheDir = resolveCliCompileCacheDir({ platform, home, env });
    const measured = yield* measureCacheTarget(compileCacheDir, options.forceRefresh);
    if (measured !== null && measured.bytes > 0 && measured.itemCount > 0) {
      records.push({
        entry: {
          id: "runtime:t3-compile-cache",
          scope: "t3-runtime",
          kind: "t3-compile-cache",
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath: compileCacheDir,
          paths: [compileCacheDir],
          itemCount: measured.itemCount,
          bytes: measured.bytes,
          lastModifiedAt: toIsoOrNull(measured.lastModifiedMs),
          safety: "safe",
          status: "safe",
          lockReason: null,
        },
        cleanMode: "clear-children",
        containmentRoot: compileCacheDir,
      });
    }
  }

  // 3. Scan machine-wide developer toolchain caches (caution / opt-in).
  if (options.includeToolchainCaches !== false) {
    const toolchainDefs = buildToolchainDefinitions({ platform, home, env });
    for (const def of toolchainDefs) {
      const uniquePaths = [...new Set(def.paths.map((p) => path.resolve(p)))];
      let bytes = 0;
      let items = 0;
      let latestMtime: number | null = null;
      const presentPaths: string[] = [];

      for (const dir of uniquePaths) {
        const measured = yield* measureCacheTarget(dir, options.forceRefresh);
        if (measured === null || measured.bytes <= 0 || measured.itemCount <= 0) continue;
        presentPaths.push(dir);
        bytes += measured.bytes;
        items += measured.itemCount;
        if (
          measured.lastModifiedMs !== null &&
          (latestMtime === null || measured.lastModifiedMs > latestMtime)
        ) {
          latestMtime = measured.lastModifiedMs;
        }
      }

      if (presentPaths.length === 0 || bytes <= 0) continue;

      const blockedByBrowser =
        def.activeBrowserEngines !== undefined &&
        options.headlessBrowsers.some(
          (browser) =>
            browser.status === "active-test" && def.activeBrowserEngines!.includes(browser.engine),
        );

      records.push({
        entry: {
          id: `toolchain:${def.kind}`,
          scope: "toolchain",
          kind: def.kind,
          projectId: null,
          projectName: null,
          repositoryPath: null,
          workspacePath: null,
          displayPath:
            presentPaths.length > 1
              ? `${presentPaths[0]} (+${presentPaths.length - 1})`
              : presentPaths[0]!,
          paths: presentPaths,
          itemCount: items,
          bytes,
          lastModifiedAt: toIsoOrNull(latestMtime),
          safety: "caution",
          status: blockedByBrowser ? "protected" : "caution",
          lockReason: blockedByBrowser ? "active-browser" : null,
        },
        cleanMode: def.cleanMode,
        containmentRoot: presentPaths.length === 1 ? presentPaths[0]! : home,
      });
    }
  }

  const scopeRank = (scope: ForkRuntimeCacheScope) =>
    scope === "workspace" ? 0 : scope === "t3-runtime" ? 1 : 2;
  const statusRank = (status: ForkRuntimeCacheStatus) =>
    status === "safe" ? 0 : status === "caution" ? 1 : 2;

  return records.toSorted((a, b) => {
    const st = statusRank(a.entry.status) - statusRank(b.entry.status);
    if (st !== 0) return st;
    const sc = scopeRank(a.entry.scope) - scopeRank(b.entry.scope);
    if (sc !== 0) return sc;
    return b.entry.bytes - a.entry.bytes;
  });
});

export const cleanScannedCacheRecord = Effect.fn("ForkRuntimeCache.cleanRecord")(function* (
  record: ScannedCacheRecord,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;

  const caseInsensitive = platform === "darwin" || platform === "win32";
  const normalizeKey = (target: string) => {
    const resolved = path.resolve(target);
    return caseInsensitive ? resolved.normalize("NFC").toLowerCase() : resolved;
  };
  const realKey = (target: string) =>
    fs.realPath(target).pipe(
      Effect.map(normalizeKey),
      Effect.orElseSucceed(() => normalizeKey(target)),
    );

  const rootKey = yield* realKey(record.containmentRoot);
  const homeKey = yield* realKey(home);
  const isStrictDescendant = (parentKey: string, childKey: string) =>
    childKey.length > parentKey.length &&
    childKey.startsWith(parentKey) &&
    (parentKey.endsWith(path.sep) ||
      childKey[parentKey.length] === path.sep ||
      childKey[parentKey.length] === "/");

  let removedAny = false;
  let failureReason: string | null = null;

  for (const target of record.entry.paths) {
    const targetStat = yield* fs.lstat(target).pipe(Effect.orElseSucceed(() => null));
    if (targetStat === null || targetStat.type === "SymbolicLink") continue;

    const targetKey = yield* realKey(target);
    if (targetKey === homeKey || targetKey === normalizeKey(path.parse(target).root)) {
      failureReason = "Refusing to clean home or filesystem root directory.";
      continue;
    }

    if (record.cleanMode === "clear-children") {
      if (targetKey !== rootKey && !isStrictDescendant(rootKey, targetKey)) {
        failureReason = "Cache directory is outside its expected root.";
        continue;
      }
      if (targetStat.type !== "Directory") continue;

      const children = yield* fs.readDirectory(target).pipe(Effect.orElseSucceed(() => []));
      for (const childName of children) {
        const childPath = path.join(target, childName);
        const childStat = yield* fs.lstat(childPath).pipe(Effect.orElseSucceed(() => null));
        if (childStat === null || childStat.type === "SymbolicLink") continue;
        const childKey = yield* realKey(childPath);
        if (!isStrictDescendant(targetKey, childKey)) continue;

        const err = yield* fs.remove(childPath, { recursive: true, force: true }).pipe(
          Effect.as(null as string | null),
          Effect.catch((cause) =>
            Effect.succeed(cause instanceof Error ? cause.message : String(cause)),
          ),
        );
        if (err === null) {
          removedAny = true;
        } else if (failureReason === null) {
          failureReason = err;
        }
      }
      invalidateCacheSizeCache(target);
      continue;
    }

    // `remove-targets`: every path must be strictly inside its containment root.
    if (!isStrictDescendant(rootKey, targetKey)) {
      failureReason = "Cache target is outside its expected root.";
      continue;
    }

    const err = yield* fs.remove(target, { recursive: true, force: true }).pipe(
      Effect.as(null as string | null),
      Effect.catch((cause) =>
        Effect.succeed(cause instanceof Error ? cause.message : String(cause)),
      ),
    );
    if (err === null) {
      removedAny = true;
      invalidateCacheSizeCache(target);
      // Remove now-empty repository bucket inside worktree-checkouts while keeping buckets with active `.staging-*`.
      if (record.entry.kind === "t3-worktree-checkout-cache") {
        const parentDir = path.dirname(target);
        const parentKey = yield* realKey(parentDir);
        if (isStrictDescendant(rootKey, parentKey)) {
          const remaining = yield* fs
            .readDirectory(parentDir)
            .pipe(Effect.orElseSucceed(() => null));
          if (remaining !== null && remaining.length === 0) {
            yield* fs.remove(parentDir, { recursive: true, force: true }).pipe(Effect.ignore);
          }
        }
      }
    } else if (failureReason === null) {
      failureReason = err;
    }
  }

  return {
    cleaned: removedAny && failureReason === null,
    bytesFreed: removedAny ? record.entry.bytes : 0,
    reason: failureReason,
  };
});
