// fork: shared non-rendering logic for worktree, port, and headless browser runtime views.
import type {
  DiscoveredLocalServer,
  EnvironmentId,
  ForkRuntimeCacheEntry,
  ForkRuntimeHeadlessBrowserEntry,
  ForkRuntimeOrphanBranchEntry,
  ForkRuntimeSnapshot,
  ForkRuntimeWorktreeEntry,
  ScopedProjectRef,
  ScopedThreadRef,
} from "@t3tools/contracts";

export interface RuntimeEnvironmentMeta {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isLocal: boolean;
}

export interface RuntimeProjectMeta {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface ScopedRuntimeWorktree extends ForkRuntimeWorktreeEntry {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly projectKey: string;
  readonly selectionKey: string;
}

export interface ScopedRuntimeBranch extends ForkRuntimeOrphanBranchEntry {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly projectKey: string;
  readonly selectionKey: string;
}

export interface ScopedRuntimeBrowser extends ForkRuntimeHeadlessBrowserEntry {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly key: string;
  readonly selectionKey: string;
}

export interface ScopedRuntimeCache extends ForkRuntimeCacheEntry {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly projectKey: string | null;
  readonly selectionKey: string;
}

export interface RuntimeProjectCacheGroup {
  readonly key: string;
  readonly projectName: string;
  readonly repositoryPath: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly totalBytes: number;
  readonly safeBytes: number;
  readonly safeCount: number;
  readonly items: readonly ScopedRuntimeCache[];
}

export interface RuntimePortThreadInfo {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly archivedAt?: unknown | null | undefined;
}

export interface ScopedRuntimePort {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly projectKey: string;
  readonly projectId: string;
  readonly projectName: string | null;
  readonly port: number;
  readonly pid: number | null;
  readonly processName: string | null;
  readonly server: DiscoveredLocalServer;
  readonly source: "agent" | "terminal";
  readonly orphan: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
  readonly branch: string | null;
  readonly worktreeName: string | null;
}

export interface RuntimeProjectSummary {
  readonly key: string;
  readonly name: string;
  readonly repositoryPath: string | null;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly worktreeCount: number;
  readonly safeWorktreeCount: number;
  readonly orphanBranchCount: number;
  readonly cacheCount: number;
  readonly safeCacheCount: number;
  readonly reclaimableCount: number;
  readonly portCount: number;
  readonly totalBytes: number;
  readonly reclaimableBytes: number;
}

export interface RuntimeProjectWorktreeGroup {
  readonly key: string;
  readonly projectName: string;
  readonly repositoryPath: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly isLocalEnvironment: boolean;
  readonly totalBytes: number;
  readonly safeCount: number;
  readonly items: readonly ScopedRuntimeWorktree[];
}

export interface RuntimeOverviewStats {
  readonly safeWorktreeCount: number;
  readonly activeWorktreeCount: number;
  readonly lockedWorktreeCount: number;
  readonly orphanBranchCount: number;
  readonly safeCacheCount: number;
  readonly cautionCacheCount: number;
  readonly protectedCacheCount: number;
  readonly totalCacheCount: number;
  readonly reclaimableCacheBytes: number;
  readonly cautionCacheBytes: number;
  readonly totalCacheBytes: number;
  readonly reclaimableDiskBytes: number;
  readonly activeDiskBytes: number;
  readonly lockedDiskBytes: number;
  readonly totalDiskBytes: number;
  readonly orphanBrowserCount: number;
  readonly totalBrowserCount: number;
  readonly orphanBrowserBytes: number;
  readonly activePortCount: number;
  readonly orphanPortCount: number;
  readonly hasAnySafeCleanup: boolean;
}

export const HEADLESS_ENGINE_BRANDS = {
  playwright: "Playwright",
  vitest: "Vitest",
  puppeteer: "Puppeteer",
  "headless-chromium": "Chromium",
} as const;

export const RUNTIME_AGENT_SOURCE_LABEL = "Agent" as const;

const folderName = (path: string): string =>
  path.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? path;

export function shortenHomePath(rawPath: string): string {
  return rawPath.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

export function makeProjectKey(
  environmentId: EnvironmentId,
  projectId: string | null,
  fallbackPath: string,
): string {
  return `${environmentId}:${projectId ?? fallbackPath}`;
}

function makeWorktreeSelectionKey(environmentId: EnvironmentId, worktreePath: string): string {
  return `wt:${environmentId}:${worktreePath}`;
}

function makeBranchSelectionKey(
  environmentId: EnvironmentId,
  repositoryPath: string,
  branch: string,
): string {
  return `br:${environmentId}:${repositoryPath}\0${branch}`;
}

function makeBrowserSelectionKey(environmentId: EnvironmentId, pid: number): string {
  return `hb:${environmentId}:${pid}`;
}

function makeCacheSelectionKey(environmentId: EnvironmentId, cacheId: string): string {
  return `cache:${environmentId}:${cacheId}`;
}

export function collectRuntimeItems(input: {
  readonly environments: readonly RuntimeEnvironmentMeta[];
  readonly snapshotsByEnvironment: ReadonlyMap<EnvironmentId, ForkRuntimeSnapshot>;
  readonly filterEnvironmentId: EnvironmentId | null;
}): {
  readonly worktrees: readonly ScopedRuntimeWorktree[];
  readonly orphanBranches: readonly ScopedRuntimeBranch[];
  readonly headlessBrowsers: readonly ScopedRuntimeBrowser[];
  readonly caches: readonly ScopedRuntimeCache[];
} {
  const worktrees: ScopedRuntimeWorktree[] = [];
  const orphanBranches: ScopedRuntimeBranch[] = [];
  const headlessBrowsers: ScopedRuntimeBrowser[] = [];
  const caches: ScopedRuntimeCache[] = [];

  for (const env of input.environments) {
    if (input.filterEnvironmentId !== null && env.environmentId !== input.filterEnvironmentId) {
      continue;
    }
    const snapshot = input.snapshotsByEnvironment.get(env.environmentId);
    if (!snapshot) continue;

    for (const wt of snapshot.worktrees) {
      worktrees.push({
        ...wt,
        environmentId: env.environmentId,
        environmentLabel: env.label,
        isLocalEnvironment: env.isLocal,
        projectKey: makeProjectKey(env.environmentId, wt.projectId, wt.repositoryPath),
        selectionKey: makeWorktreeSelectionKey(env.environmentId, wt.worktreePath),
      });
    }
    for (const br of snapshot.orphanBranches) {
      orphanBranches.push({
        ...br,
        environmentId: env.environmentId,
        environmentLabel: env.label,
        isLocalEnvironment: env.isLocal,
        projectKey: makeProjectKey(env.environmentId, br.projectId, br.repositoryPath),
        selectionKey: makeBranchSelectionKey(env.environmentId, br.repositoryPath, br.branch),
      });
    }
    for (const browser of snapshot.headlessBrowsers) {
      headlessBrowsers.push({
        ...browser,
        environmentId: env.environmentId,
        environmentLabel: env.label,
        isLocalEnvironment: env.isLocal,
        key: `${env.environmentId}:${browser.pid}`,
        selectionKey: makeBrowserSelectionKey(env.environmentId, browser.pid),
      });
    }
    for (const cache of snapshot.caches ?? []) {
      caches.push({
        ...cache,
        environmentId: env.environmentId,
        environmentLabel: env.label,
        isLocalEnvironment: env.isLocal,
        projectKey:
          cache.scope === "workspace" && (cache.projectId !== null || cache.repositoryPath !== null)
            ? makeProjectKey(env.environmentId, cache.projectId, cache.repositoryPath ?? cache.id)
            : null,
        selectionKey: makeCacheSelectionKey(env.environmentId, cache.id),
      });
    }
  }

  worktrees.sort((a, b) => {
    const rank = (status: ForkRuntimeWorktreeEntry["status"]) =>
      status === "safe" ? 0 : status === "active" ? 1 : 2;
    const diff = rank(a.status) - rank(b.status);
    if (diff !== 0) return diff;
    return (b.bytes ?? 0) - (a.bytes ?? 0);
  });

  headlessBrowsers.sort((a, b) => {
    const rank = (status: ForkRuntimeHeadlessBrowserEntry["status"]) =>
      status === "orphan" ? 0 : status === "idle" ? 1 : 2;
    const diff = rank(a.status) - rank(b.status);
    if (diff !== 0) return diff;
    return b.rssBytes - a.rssBytes;
  });

  caches.sort((a, b) => {
    const statusRank = (status: ForkRuntimeCacheEntry["status"]) =>
      status === "safe" ? 0 : status === "caution" ? 1 : 2;
    const scopeRank = (scope: ForkRuntimeCacheEntry["scope"]) =>
      scope === "workspace" ? 0 : scope === "t3-runtime" ? 1 : 2;
    const stDiff = statusRank(a.status) - statusRank(b.status);
    if (stDiff !== 0) return stDiff;
    const scDiff = scopeRank(a.scope) - scopeRank(b.scope);
    if (scDiff !== 0) return scDiff;
    return b.bytes - a.bytes;
  });

  return { worktrees, orphanBranches, headlessBrowsers, caches };
}

export function selectScopedRuntimePorts(input: {
  readonly environments: readonly RuntimeEnvironmentMeta[];
  readonly serversByEnvironment: ReadonlyMap<EnvironmentId, readonly DiscoveredLocalServer[]>;
  readonly threads: readonly RuntimePortThreadInfo[];
  readonly projects?: readonly RuntimeProjectMeta[];
  readonly filterEnvironmentId: EnvironmentId | null;
  readonly projectRefs?: readonly ScopedProjectRef[];
}): readonly ScopedRuntimePort[] {
  const projectRefs = input.projectRefs ?? [];
  const projectsByKey = new Map<string, RuntimeProjectMeta>();
  for (const proj of input.projects ?? []) {
    projectsByKey.set(`${proj.environmentId}:${proj.id}`, proj);
  }
  const results: ScopedRuntimePort[] = [];

  for (const env of input.environments) {
    if (input.filterEnvironmentId !== null && env.environmentId !== input.filterEnvironmentId) {
      continue;
    }
    const servers = input.serversByEnvironment.get(env.environmentId);
    if (!servers || servers.length === 0) continue;

    const allowedProjectIds = new Set<string>(
      projectRefs
        .filter((ref) => ref.environmentId === env.environmentId)
        .map((ref) => ref.projectId),
    );
    const allEnvThreads = new Map<string, RuntimePortThreadInfo>();
    for (const thread of input.threads) {
      if (thread.environmentId === env.environmentId) {
        allEnvThreads.set(thread.id, thread);
      }
    }

    const seenPorts = new Set<number>();
    for (const server of servers) {
      const ownerThreadId = server.terminal?.threadId ?? server.agent?.threadId ?? null;
      if (ownerThreadId === null) continue;
      if (seenPorts.has(server.port)) continue;

      // Only list servers owned by threads known to this environment; foreign T3CODE_THREAD_ID
      // values (official T3 Code running side-by-side, another dev server, or inherited desktop
      // apps) do not belong to this environment and must never appear as stoppable orphans.
      const thread = allEnvThreads.get(ownerThreadId) ?? null;
      if (thread === null) continue;
      if (projectRefs.length > 0 && !allowedProjectIds.has(thread.projectId)) {
        continue;
      }

      seenPorts.add(server.port);
      const orphan = thread.archivedAt !== null && thread.archivedAt !== undefined;
      const source: ScopedRuntimePort["source"] = server.terminal !== null ? "terminal" : "agent";
      const projectKey = `${env.environmentId}:${thread.projectId}`;
      const projectMeta = projectsByKey.get(projectKey);

      results.push({
        key: `${env.environmentId}:${server.pid ?? "nopid"}:${server.port}`,
        environmentId: env.environmentId,
        environmentLabel: env.label,
        isLocalEnvironment: env.isLocal,
        projectKey,
        projectId: thread.projectId,
        projectName: projectMeta?.title ?? null,
        port: server.port,
        pid: server.pid,
        processName: server.processName,
        server,
        source,
        orphan,
        threadRef: {
          environmentId: env.environmentId,
          threadId: thread.id as ScopedThreadRef["threadId"],
        },
        threadTitle: thread.title,
        branch: thread.branch,
        worktreeName: thread.worktreePath !== null ? folderName(thread.worktreePath) : null,
      });
    }
  }

  return [...results].sort((a, b) => {
    if (a.orphan !== b.orphan) return a.orphan ? -1 : 1;
    return a.port - b.port;
  });
}

function normalizeSummaryPath(rawPath: string): string {
  const normalized = rawPath.replaceAll("\\", "/").replace(/\/+$/u, "");
  return normalized || "/";
}

export function makeWorktreeDiskKey(environmentId: EnvironmentId, worktreePath: string): string {
  return `${environmentId}:${normalizeSummaryPath(worktreePath)}`;
}

export function collectRuntimeProjects(input: {
  readonly worktrees: readonly ScopedRuntimeWorktree[];
  readonly orphanBranches: readonly ScopedRuntimeBranch[];
  readonly ports: readonly ScopedRuntimePort[];
  readonly caches?: readonly ScopedRuntimeCache[];
  readonly projects?: readonly RuntimeProjectMeta[];
}): readonly RuntimeProjectSummary[] {
  const projectMetaByKey = new Map<string, RuntimeProjectMeta>();
  for (const proj of input.projects ?? []) {
    projectMetaByKey.set(`${proj.environmentId}:${proj.id}`, proj);
  }

  const map = new Map<
    string,
    {
      readonly key: string;
      name: string;
      repositoryPath: string | null;
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly isLocalEnvironment: boolean;
      worktreeCount: number;
      safeWorktreeCount: number;
      orphanBranchCount: number;
      cacheCount: number;
      safeCacheCount: number;
      portCount: number;
      totalBytes: number;
      reclaimableBytes: number;
    }
  >();

  const ensure = (entry: {
    readonly projectKey: string;
    readonly name: string;
    readonly repositoryPath: string | null;
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly isLocalEnvironment: boolean;
  }) => {
    let existing = map.get(entry.projectKey);
    if (!existing) {
      const meta = projectMetaByKey.get(entry.projectKey);
      existing = {
        key: entry.projectKey,
        name: entry.name || meta?.title || folderName(entry.repositoryPath ?? entry.projectKey),
        repositoryPath: entry.repositoryPath ?? meta?.workspaceRoot ?? null,
        environmentId: entry.environmentId,
        environmentLabel: entry.environmentLabel,
        isLocalEnvironment: entry.isLocalEnvironment,
        worktreeCount: 0,
        safeWorktreeCount: 0,
        orphanBranchCount: 0,
        cacheCount: 0,
        safeCacheCount: 0,
        portCount: 0,
        totalBytes: 0,
        reclaimableBytes: 0,
      };
      map.set(entry.projectKey, existing);
    } else if (existing.repositoryPath === null && entry.repositoryPath !== null) {
      existing.repositoryPath = entry.repositoryPath;
    }
    return existing;
  };

  const countedWorktreeKeys = new Set<string>();
  for (const wt of input.worktrees) {
    const item = ensure({
      projectKey: wt.projectKey,
      name: wt.projectName,
      repositoryPath: wt.repositoryPath,
      environmentId: wt.environmentId,
      environmentLabel: wt.environmentLabel,
      isLocalEnvironment: wt.isLocalEnvironment,
    });
    const bytes = wt.bytes ?? 0;
    item.worktreeCount++;
    item.totalBytes += bytes;
    if (wt.bytes !== null) {
      countedWorktreeKeys.add(makeWorktreeDiskKey(wt.environmentId, wt.worktreePath));
    }
    if (wt.status === "safe") {
      item.safeWorktreeCount++;
      item.reclaimableBytes += bytes;
    }
  }

  for (const br of input.orphanBranches) {
    const item = ensure({
      projectKey: br.projectKey,
      name: br.projectName,
      repositoryPath: br.repositoryPath,
      environmentId: br.environmentId,
      environmentLabel: br.environmentLabel,
      isLocalEnvironment: br.isLocalEnvironment,
    });
    item.orphanBranchCount++;
  }

  for (const cache of input.caches ?? []) {
    if (cache.scope !== "workspace" || cache.projectKey === null) continue;
    const item = ensure({
      projectKey: cache.projectKey,
      name: cache.projectName ?? folderName(cache.repositoryPath ?? cache.displayPath),
      repositoryPath: cache.repositoryPath,
      environmentId: cache.environmentId,
      environmentLabel: cache.environmentLabel,
      isLocalEnvironment: cache.isLocalEnvironment,
    });
    item.cacheCount++;
    const alreadyCountedInWorktree =
      cache.workspacePath !== null &&
      countedWorktreeKeys.has(makeWorktreeDiskKey(cache.environmentId, cache.workspacePath));
    if (!alreadyCountedInWorktree) {
      item.totalBytes += cache.bytes;
    }
    if (cache.status === "safe") {
      item.safeCacheCount++;
      item.reclaimableBytes += cache.bytes;
    }
  }

  for (const port of input.ports) {
    const meta = projectMetaByKey.get(port.projectKey);
    const item = ensure({
      projectKey: port.projectKey,
      name: port.projectName ?? meta?.title ?? port.projectId,
      repositoryPath: meta?.workspaceRoot ?? null,
      environmentId: port.environmentId,
      environmentLabel: port.environmentLabel,
      isLocalEnvironment: port.isLocalEnvironment,
    });
    item.portCount++;
  }

  return [...map.values()]
    .map((item): RuntimeProjectSummary => ({
      ...item,
      reclaimableCount: item.safeWorktreeCount + item.orphanBranchCount + item.safeCacheCount,
    }))
    .sort((a, b) => {
      if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes;
      if (b.reclaimableCount !== a.reclaimableCount) return b.reclaimableCount - a.reclaimableCount;
      if (b.portCount !== a.portCount) return b.portCount - a.portCount;
      return a.name.localeCompare(b.name);
    });
}

export function groupWorkspaceCachesByProject(
  caches: readonly ScopedRuntimeCache[],
): readonly RuntimeProjectCacheGroup[] {
  const groups = new Map<
    string,
    {
      readonly key: string;
      readonly projectName: string;
      readonly repositoryPath: string;
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly isLocalEnvironment: boolean;
      totalBytes: number;
      safeBytes: number;
      safeCount: number;
      items: ScopedRuntimeCache[];
    }
  >();

  for (const cache of caches) {
    if (cache.scope !== "workspace" || cache.projectKey === null) continue;
    let group = groups.get(cache.projectKey);
    if (!group) {
      group = {
        key: cache.projectKey,
        projectName: cache.projectName ?? folderName(cache.repositoryPath ?? cache.displayPath),
        repositoryPath: cache.repositoryPath ?? cache.workspacePath ?? "",
        environmentId: cache.environmentId,
        environmentLabel: cache.environmentLabel,
        isLocalEnvironment: cache.isLocalEnvironment,
        totalBytes: 0,
        safeBytes: 0,
        safeCount: 0,
        items: [],
      };
      groups.set(cache.projectKey, group);
    }
    group.totalBytes += cache.bytes;
    if (cache.status === "safe") {
      group.safeBytes += cache.bytes;
      group.safeCount++;
    }
    group.items.push(cache);
  }

  return [...groups.values()].sort((a, b) => b.totalBytes - a.totalBytes);
}

export function groupWorktreesByProject(
  worktrees: readonly ScopedRuntimeWorktree[],
  filter: "all" | "safe" | "locked",
): readonly RuntimeProjectWorktreeGroup[] {
  const filtered = worktrees.filter((wt) => {
    if (filter === "safe") return wt.status === "safe";
    if (filter === "locked") return wt.status !== "safe";
    return true;
  });

  const groups = new Map<
    string,
    {
      readonly key: string;
      readonly projectName: string;
      readonly repositoryPath: string;
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly isLocalEnvironment: boolean;
      totalBytes: number;
      safeCount: number;
      items: ScopedRuntimeWorktree[];
    }
  >();

  for (const wt of filtered) {
    const key = wt.projectKey;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        projectName: wt.projectName,
        repositoryPath: wt.repositoryPath,
        environmentId: wt.environmentId,
        environmentLabel: wt.environmentLabel,
        isLocalEnvironment: wt.isLocalEnvironment,
        totalBytes: 0,
        safeCount: 0,
        items: [],
      };
      groups.set(key, group);
    }
    group.totalBytes += wt.bytes ?? 0;
    if (wt.status === "safe") group.safeCount++;
    group.items.push(wt);
  }

  return [...groups.values()].sort((a, b) => b.totalBytes - a.totalBytes);
}

export function summarizeRuntimeOverview(input: {
  readonly worktrees: readonly ScopedRuntimeWorktree[];
  readonly orphanBranches: readonly ScopedRuntimeBranch[];
  readonly headlessBrowsers: readonly ScopedRuntimeBrowser[];
  readonly ports: readonly ScopedRuntimePort[];
  readonly caches?: readonly ScopedRuntimeCache[];
}): RuntimeOverviewStats {
  let safeWorktreeCount = 0;
  let activeWorktreeCount = 0;
  let lockedWorktreeCount = 0;
  let reclaimableWorktreeBytes = 0;
  let activeDiskBytes = 0;
  let lockedDiskBytes = 0;

  const countedWorktreeKeys = new Set<string>();
  for (const wt of input.worktrees) {
    const bytes = wt.bytes ?? 0;
    if (wt.bytes !== null) {
      countedWorktreeKeys.add(makeWorktreeDiskKey(wt.environmentId, wt.worktreePath));
    }
    if (wt.status === "safe") {
      safeWorktreeCount++;
      reclaimableWorktreeBytes += bytes;
    } else if (wt.status === "active") {
      activeWorktreeCount++;
      activeDiskBytes += bytes;
    } else {
      lockedWorktreeCount++;
      lockedDiskBytes += bytes;
    }
  }

  let safeCacheCount = 0;
  let cautionCacheCount = 0;
  let protectedCacheCount = 0;
  let reclaimableCacheBytes = 0;
  let cautionCacheBytes = 0;
  let totalCacheBytes = 0;
  let nonOverlappingCacheBytes = 0;
  for (const cache of input.caches ?? []) {
    totalCacheBytes += cache.bytes;
    const alreadyCountedInWorktree =
      cache.scope === "workspace" &&
      cache.workspacePath !== null &&
      countedWorktreeKeys.has(makeWorktreeDiskKey(cache.environmentId, cache.workspacePath));
    if (!alreadyCountedInWorktree) {
      nonOverlappingCacheBytes += cache.bytes;
    }
    if (cache.status === "safe") {
      safeCacheCount++;
      reclaimableCacheBytes += cache.bytes;
    } else if (cache.status === "caution") {
      cautionCacheCount++;
      cautionCacheBytes += cache.bytes;
    } else {
      protectedCacheCount++;
    }
  }

  let orphanBrowserCount = 0;
  let orphanBrowserBytes = 0;
  for (const browser of input.headlessBrowsers) {
    if (browser.status === "orphan") {
      orphanBrowserCount++;
      orphanBrowserBytes += browser.rssBytes;
    }
  }

  let orphanPortCount = 0;
  for (const port of input.ports) {
    if (port.orphan) orphanPortCount++;
  }

  const reclaimableDiskBytes = reclaimableWorktreeBytes + reclaimableCacheBytes;
  const totalDiskBytes =
    reclaimableWorktreeBytes + activeDiskBytes + lockedDiskBytes + nonOverlappingCacheBytes;
  const hasAnySafeCleanup =
    safeWorktreeCount > 0 ||
    input.orphanBranches.length > 0 ||
    orphanBrowserCount > 0 ||
    safeCacheCount > 0;

  return {
    safeWorktreeCount,
    activeWorktreeCount,
    lockedWorktreeCount,
    orphanBranchCount: input.orphanBranches.length,
    safeCacheCount,
    cautionCacheCount,
    protectedCacheCount,
    totalCacheCount: (input.caches ?? []).length,
    reclaimableCacheBytes,
    cautionCacheBytes,
    totalCacheBytes,
    reclaimableDiskBytes,
    activeDiskBytes,
    lockedDiskBytes,
    totalDiskBytes,
    orphanBrowserCount,
    totalBrowserCount: input.headlessBrowsers.length,
    orphanBrowserBytes,
    activePortCount: input.ports.length,
    orphanPortCount,
    hasAnySafeCleanup,
  };
}

export function formatCompactDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return "<1m";
  const minutes = Math.floor(safe / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export function formatCompactAge(isoDate: string | null, nowMs: number): string {
  if (!isoDate) return "";
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return "";
  const deltaSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (deltaSeconds < 60) return "<1m";
  return formatCompactDuration(deltaSeconds);
}
