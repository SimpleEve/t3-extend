// fork: RPC queries, commands, and multi-environment state for the worktree & runtime manager.
import { useAtomValue } from "@effect/atom-react";
import {
  collectRuntimeItems,
  collectRuntimeProjects,
  selectScopedRuntimePorts,
  summarizeRuntimeOverview,
  type RuntimeEnvironmentMeta,
  type RuntimeOverviewStats,
  type RuntimeProjectMeta,
  type RuntimeProjectSummary,
  type ScopedRuntimeBranch,
  type ScopedRuntimeBrowser,
  type ScopedRuntimeCache,
  type ScopedRuntimePort,
  type ScopedRuntimeWorktree,
} from "@t3tools/client-runtime/fork/runtime/summary";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  FORK_RUNTIME_WS_METHODS,
  type DiscoveredLocalServer,
  type EnvironmentId,
  type ForkRuntimeSnapshot,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAllQuietThreadShells, useProjects } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useWindowVisible } from "../useWindowVisible";

const forkRuntimeSnapshotAtom = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork-runtime:snapshot",
  tag: FORK_RUNTIME_WS_METHODS.snapshot,
  staleTimeMs: 30_000,
  idleTtlMs: 120_000,
});

const serial = {
  mode: "serial" as const,
  key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
};

export const forkRuntimeCommands = {
  removeWorktree: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:remove-worktree",
    tag: FORK_RUNTIME_WS_METHODS.removeWorktree,
    concurrency: serial,
  }),
  deleteBranch: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:delete-branch",
    tag: FORK_RUNTIME_WS_METHODS.deleteBranch,
    concurrency: serial,
  }),
  killHeadlessBrowser: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:kill-headless-browser",
    tag: FORK_RUNTIME_WS_METHODS.killHeadlessBrowser,
    concurrency: serial,
  }),
  cleanOrphanBrowsers: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:clean-orphan-browsers",
    tag: FORK_RUNTIME_WS_METHODS.cleanOrphanBrowsers,
    concurrency: serial,
  }),
  cleanCaches: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:clean-caches",
    tag: FORK_RUNTIME_WS_METHODS.cleanCaches,
    concurrency: serial,
  }),
  cleanSafe: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:clean-safe",
    tag: FORK_RUNTIME_WS_METHODS.cleanSafe,
    concurrency: serial,
  }),
  setIdleBrowserReclaim: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:fork-runtime:set-idle-browser-reclaim",
    tag: FORK_RUNTIME_WS_METHODS.setIdleBrowserReclaim,
    concurrency: serial,
  }),
};

const runtimeSnapshotsListAtom = environmentAtomList("fork-runtime-snapshots", (environmentId) =>
  forkRuntimeSnapshotAtom({ environmentId, input: {} }),
);

const runtimePortsListAtom = environmentAtomList("fork-runtime-ports", (environmentId) =>
  previewEnvironment.discoveredServers({ environmentId, input: {} }),
);

export function refreshForkRuntimeEnvironment(environmentId: EnvironmentId) {
  appAtomRegistry.refresh(forkRuntimeSnapshotAtom({ environmentId, input: {} }));
}

export function refreshForkRuntimeEnvironments(environmentIds: readonly EnvironmentId[]) {
  for (const environmentId of environmentIds) {
    refreshForkRuntimeEnvironment(environmentId);
  }
}

/** Lightweight single-environment snapshot hook for sidebar footer popovers & chips. */
export function useEnvironmentRuntimeSnapshot(
  environmentId: EnvironmentId | null,
  enabled: boolean,
): ForkRuntimeSnapshot | null {
  return useEnvironmentRuntimeQuery(enabled ? environmentId : null).data;
}

export function useEnvironmentRuntimeQuery(environmentId: EnvironmentId | null) {
  const visible = useWindowVisible();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const activeEnvId = visible && canRead ? environmentId : null;
  return useEnvironmentQuery(
    activeEnvId !== null
      ? forkRuntimeSnapshotAtom({ environmentId: activeEnvId, input: {} })
      : null,
  );
}

/** Lightweight aggregate badge counts across connected environments for the sidebar utility icon. */
export function useRuntimeAttentionCounts(): {
  readonly orphanBrowsers: number;
  readonly safeWorktrees: number;
  readonly safeCaches: number;
  readonly totalAttention: number;
} {
  const visible = useWindowVisible();
  const { environments } = useEnvironments();
  const connectedIds = visible
    ? environments
        .filter((env) => env.connection.phase === "connected")
        .map((env) => env.environmentId)
    : [];
  const results = useAtomValue(runtimeSnapshotsListAtom(environmentIdsKey(connectedIds)));

  let orphanBrowsers = 0;
  let safeWorktrees = 0;
  let safeCaches = 0;
  for (const result of results) {
    if (!AsyncResult.isSuccess(result)) continue;
    for (const wt of result.value.worktrees) {
      if (wt.status === "safe") safeWorktrees++;
    }
    for (const browser of result.value.headlessBrowsers) {
      if (browser.status === "orphan") orphanBrowsers++;
    }
    for (const cache of result.value.caches ?? []) {
      if (cache.status === "safe") safeCaches++;
    }
  }
  return {
    orphanBrowsers,
    safeWorktrees,
    safeCaches,
    totalAttention: orphanBrowsers + safeWorktrees + safeCaches,
  };
}

export interface MultiEnvironmentRuntimeView {
  readonly environments: readonly RuntimeEnvironmentMeta[];
  readonly projects: readonly RuntimeProjectSummary[];
  readonly worktrees: readonly ScopedRuntimeWorktree[];
  readonly orphanBranches: readonly ScopedRuntimeBranch[];
  readonly headlessBrowsers: readonly ScopedRuntimeBrowser[];
  readonly caches: readonly ScopedRuntimeCache[];
  readonly ports: readonly ScopedRuntimePort[];
  readonly overview: RuntimeOverviewStats;
  readonly idleBrowserReclaimEnabled: boolean;
  readonly idleBrowserTimeoutMinutes: number;
  readonly isLoading: boolean;
  readonly hasLoaded: boolean;
  readonly refreshAll: () => void;
}

export function useMultiEnvironmentRuntime(
  filterEnvironmentId: EnvironmentId | null,
): MultiEnvironmentRuntimeView {
  const { environments } = useEnvironments();
  const connected = environments.filter((env) => env.connection.phase === "connected");
  const connectedIds = connected.map((env) => env.environmentId);
  const key = environmentIdsKey(connectedIds);

  const snapshotResults = useAtomValue(runtimeSnapshotsListAtom(key));
  const portResults = useAtomValue(runtimePortsListAtom(key));
  const threads = useAllQuietThreadShells();
  const allProjects = useProjects();

  const envMetas: RuntimeEnvironmentMeta[] = connected.map((env) => ({
    environmentId: env.environmentId,
    label: env.label,
    isLocal: env.entry.target._tag === "PrimaryConnectionTarget",
  }));

  const snapshotsByEnvironment = new Map<EnvironmentId, ForkRuntimeSnapshot>();
  let isLoading = false;
  let idleBrowserReclaimEnabled = true;
  let idleBrowserTimeoutMinutes = 10;
  let pickedConfig = false;

  for (let i = 0; i < connected.length; i++) {
    const env = connected[i]!;
    const res = snapshotResults[i];
    if (!res) continue;
    if (res.waiting) isLoading = true;
    if (AsyncResult.isSuccess(res)) {
      snapshotsByEnvironment.set(env.environmentId, res.value);
      if (
        !pickedConfig &&
        (filterEnvironmentId === null || filterEnvironmentId === env.environmentId)
      ) {
        idleBrowserReclaimEnabled = res.value.idleBrowserReclaimEnabled;
        idleBrowserTimeoutMinutes = res.value.idleBrowserTimeoutMinutes;
        pickedConfig = true;
      }
    }
  }

  const scopedEnvs =
    filterEnvironmentId !== null
      ? connected.filter((env) => env.environmentId === filterEnvironmentId)
      : connected;
  const hasLoaded =
    scopedEnvs.length === 0 ||
    scopedEnvs.some((env) => snapshotsByEnvironment.has(env.environmentId));

  const serversByEnvironment = new Map<EnvironmentId, readonly DiscoveredLocalServer[]>();
  for (let i = 0; i < connected.length; i++) {
    const env = connected[i]!;
    const res = portResults[i];
    if (res && AsyncResult.isSuccess(res)) {
      serversByEnvironment.set(env.environmentId, res.value.servers);
    }
  }

  const projectMetas: RuntimeProjectMeta[] = allProjects.map((project) => ({
    environmentId: project.environmentId,
    id: project.id,
    title: project.title,
    workspaceRoot: project.workspaceRoot,
  }));

  const { worktrees, orphanBranches, headlessBrowsers, caches } = collectRuntimeItems({
    environments: envMetas,
    snapshotsByEnvironment,
    filterEnvironmentId,
  });

  const ports = selectScopedRuntimePorts({
    environments: envMetas,
    serversByEnvironment,
    threads,
    projects: projectMetas,
    filterEnvironmentId,
  });

  const projects = collectRuntimeProjects({
    worktrees,
    orphanBranches,
    ports,
    caches,
    projects: projectMetas,
  });

  const overview = summarizeRuntimeOverview({
    worktrees,
    orphanBranches,
    headlessBrowsers,
    ports,
    caches,
  });

  const refreshAll = () => {
    refreshForkRuntimeEnvironments(connectedIds);
  };

  return {
    environments: envMetas,
    projects,
    worktrees,
    orphanBranches,
    headlessBrowsers,
    caches,
    ports,
    overview,
    idleBrowserReclaimEnabled,
    idleBrowserTimeoutMinutes,
    isLoading,
    hasLoaded,
    refreshAll,
  };
}
