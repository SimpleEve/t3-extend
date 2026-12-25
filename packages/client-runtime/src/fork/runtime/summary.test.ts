import {
  type DiscoveredLocalServer,
  type EnvironmentId,
  ForkRuntimeCleanSafeResult,
  ForkRuntimeSnapshot,
  type IsoDateTime,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { diskProjects, runningProjects } from "../hostResources/projects.ts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  collectRuntimeItems,
  collectRuntimeProjects,
  formatCompactDuration,
  groupWorktreesByProject,
  groupWorkspaceCachesByProject,
  selectScopedRuntimePorts,
  shortenHomePath,
  summarizeRuntimeOverview,
} from "./summary.ts";

const ENV_LOCAL = "env:local" as EnvironmentId;
const ENV_VPS = "env:vps" as EnvironmentId;
const decodeSnapshot = Schema.decodeUnknownSync(ForkRuntimeSnapshot);
const decodeCleanSafeResult = Schema.decodeUnknownSync(ForkRuntimeCleanSafeResult);

const makeSnapshot = (): ForkRuntimeSnapshot => ({
  scannedAt: "2026-12-24T06:00:00.000Z" as IsoDateTime,
  idleBrowserReclaimEnabled: true,
  idleBrowserTimeoutMinutes: 10,
  worktrees: [
    {
      id: "/wt/safe",
      projectId: "proj-1" as ProjectId,
      projectName: "t3-extend",
      repositoryPath: "/repo/t3-extend",
      worktreePath: "/wt/safe",
      branch: "feat/done",
      defaultBranch: "main",
      isExternal: false,
      mergeKind: "pr-merged",
      prNumber: 142,
      dirtyFileCount: 0,
      unpushedCommitCount: 0,
      bytes: 1_000_000,
      lastActivityAt: "2026-12-21T06:00:00.000Z" as IsoDateTime,
      status: "safe",
      lockReasons: [],
      canForceDelete: false,
      threadId: "th-1" as ThreadId,
      threadTitle: "Done thread",
      listeningPorts: [],
    },
    {
      id: "/wt/active",
      projectId: "proj-1" as ProjectId,
      projectName: "t3-extend",
      repositoryPath: "/repo/t3-extend",
      worktreePath: "/wt/active",
      branch: "feat/wip",
      defaultBranch: "main",
      isExternal: false,
      mergeKind: "unmerged",
      prNumber: null,
      dirtyFileCount: 2,
      unpushedCommitCount: 1,
      bytes: 2_000_000,
      lastActivityAt: "2026-12-24T05:59:00.000Z" as IsoDateTime,
      status: "active",
      lockReasons: ["active-thread", "uncommitted-changes"],
      canForceDelete: false,
      threadId: "th-2" as ThreadId,
      threadTitle: "WIP thread",
      listeningPorts: [5173],
    },
  ],
  orphanBranches: [
    {
      id: "/repo/t3-extend\0t3x/abc123",
      projectId: "proj-1" as ProjectId,
      projectName: "t3-extend",
      repositoryPath: "/repo/t3-extend",
      branch: "t3x/abc123",
      mergeKind: "squash-merged",
      prNumber: null,
      lastCommitAt: "2026-12-20T00:00:00.000Z" as IsoDateTime,
    },
  ],
  headlessBrowsers: [
    {
      pid: 4200,
      pgid: 4200,
      name: "chrome-headless-shell",
      engine: "playwright",
      status: "orphan",
      rssBytes: 700_000_000,
      processCount: 4,
      uptimeSeconds: 7200,
      threadId: null,
      threadTitle: null,
      command: "chrome-headless-shell --headless",
    },
    {
      pid: 4300,
      pgid: 4300,
      name: "chromium",
      engine: "vitest",
      status: "active-test",
      rssBytes: 300_000_000,
      processCount: 2,
      uptimeSeconds: 90,
      threadId: "th-2" as ThreadId,
      threadTitle: "WIP thread",
      command: "chromium --headless",
    },
  ],
  caches: [
    {
      id: "ws:/repo/t3-extend:vite-cache",
      scope: "workspace",
      kind: "vite-cache",
      projectId: "proj-1" as ProjectId,
      projectName: "t3-extend",
      repositoryPath: "/repo/t3-extend",
      workspacePath: "/repo/t3-extend",
      displayPath: "node_modules/.vite",
      paths: ["/repo/t3-extend/node_modules/.vite"],
      itemCount: 12,
      bytes: 250_000,
      lastModifiedAt: "2026-12-24T05:00:00.000Z" as IsoDateTime,
      safety: "safe",
      status: "safe",
      lockReason: null,
    },
    {
      id: "runtime:t3-rotated-logs",
      scope: "t3-runtime",
      kind: "t3-rotated-logs",
      projectId: null,
      projectName: null,
      repositoryPath: null,
      workspacePath: null,
      displayPath: "/Users/alice/.t3extend/userdata/logs",
      paths: ["/Users/alice/.t3extend/userdata/logs/server.trace.ndjson.1"],
      itemCount: 3,
      bytes: 500_000,
      lastModifiedAt: "2026-12-23T05:00:00.000Z" as IsoDateTime,
      safety: "safe",
      status: "safe",
      lockReason: null,
    },
    {
      id: "toolchain:xcode-derived-data",
      scope: "toolchain",
      kind: "xcode-derived-data",
      projectId: null,
      projectName: null,
      repositoryPath: null,
      workspacePath: null,
      displayPath: "/Users/alice/Library/Developer/Xcode/DerivedData",
      paths: ["/Users/alice/Library/Developer/Xcode/DerivedData"],
      itemCount: 40,
      bytes: 2_500_000,
      lastModifiedAt: "2026-12-22T05:00:00.000Z" as IsoDateTime,
      safety: "caution",
      status: "caution",
      lockReason: null,
    },
  ],
});

describe("fork runtime summary", () => {
  it("charges each process once to the closest known owner, never to another environment or a shared parent", () => {
    const proc = (pid: number, ppid: number, bytes: number, cpu = 0) => ({
      identity: { pid, startTimeMs: 1000 },
      ppid,
      name: "node",
      residentBytes: bytes,
      cpuPercent: cpu,
      category: "server-child" as const,
    });
    const threadId = "th-1" as ThreadId;
    const runtime = makeSnapshot();
    const rows = runningProjects({
      environmentId: ENV_LOCAL,
      cpuCount: 4,
      providers: [],
      sort: "cpu",
      descending: true,
      projects: [
        { environmentId: ENV_LOCAL, id: "p1", title: "Site" },
        { environmentId: ENV_LOCAL, id: "p2", title: "API" },
      ],
      threads: [
        { environmentId: ENV_LOCAL, id: threadId, projectId: "p1", title: "UI" },
        { environmentId: ENV_LOCAL, id: "th-2", projectId: "p2", title: "Tests" },
        { environmentId: ENV_VPS, id: threadId, projectId: "p2", title: "Foreign" },
      ],
      processes: [
        { ...proc(1, 0, 200), category: "server" },
        { ...proc(2, 1, 100), agentRoot: { agent: "codex", threadId: null } },
        proc(4, 3, 50),
        proc(3, 2, 90, 20),
        proc(5, 1, 80),
        { ...proc(6, 1, 45, 60), agentRoot: { agent: "claude", threadId: "th-2" as ThreadId } },
        proc(7, 6, 50),
        proc(8, 5, 10),
        proc(9, 10, 10),
        proc(10, 9, 20),
      ],
      terminals: [{ threadId, pid: 5, status: "running", label: "dev" }],
      servers: [
        {
          pid: 3,
          processName: "vite",
          host: "localhost",
          port: 5173,
          url: "http://localhost:5173",
          agent: { threadId },
          terminal: null,
        },
      ],
      runtime: {
        scannedAt: runtime.scannedAt,
        headlessBrowsers: [
          { ...runtime.headlessBrowsers[0]!, pid: 8, threadId, engine: "playwright" },
        ],
      },
    });
    expect(rows.map((p) => [p.title, p.cpu, p.bytes, p.count])).toEqual([
      ["API", 15, 95, 2],
      ["Site", 5, 230, 4],
      [null, 0, 330, 4],
    ]);
    expect(rows[1]?.details.map((d) => [d.source, d.bytes, d.context])).toEqual([
      ["service", 140, "UI"],
      ["browser", 10, "UI"],
      ["terminal", 80, "UI"],
    ]);
  });

  it("collects, sorts, groups, and summarizes worktrees, branches, browsers, and orphan ports", () => {
    const envs = [
      { environmentId: ENV_LOCAL, label: "MacBook Pro", isLocal: true },
      { environmentId: ENV_VPS, label: "prod-vps", isLocal: false },
    ];
    const items = collectRuntimeItems({
      environments: envs,
      snapshotsByEnvironment: new Map([[ENV_LOCAL, makeSnapshot()]]),
      filterEnvironmentId: null,
    });

    expect(items.worktrees.map((wt) => wt.branch)).toEqual(["feat/done", "feat/wip"]);
    expect(items.headlessBrowsers.map((b) => b.status)).toEqual(["orphan", "active-test"]);
    expect(items.caches.map((c) => c.kind)).toEqual([
      "vite-cache",
      "t3-rotated-logs",
      "xcode-derived-data",
    ]);

    const cacheGroups = groupWorkspaceCachesByProject(items.caches);
    expect(cacheGroups).toHaveLength(1);
    expect(cacheGroups[0]?.projectName).toBe("t3-extend");
    expect(cacheGroups[0]?.safeBytes).toBe(250_000);

    const safeGroups = groupWorktreesByProject(items.worktrees, "safe");
    expect(safeGroups).toHaveLength(1);
    expect(safeGroups[0]?.items.map((w) => w.branch)).toEqual(["feat/done"]);

    const servers: DiscoveredLocalServer[] = [
      {
        host: "127.0.0.1",
        port: 5173,
        url: "http://localhost:5173",
        pid: 101,
        processName: "vite",
        terminal: null,
        agent: { threadId: "th-2" as ThreadId },
      },
      {
        host: "127.0.0.1",
        port: 3001,
        url: "http://localhost:3001",
        pid: 202,
        processName: "node",
        terminal: null,
        agent: { threadId: "th-archived" as ThreadId },
      },
      {
        host: "127.0.0.1",
        port: 14013,
        url: "http://localhost:14013",
        pid: 303,
        processName: "WeChat",
        terminal: null,
        agent: { threadId: "th-foreign-t3-instance" as ThreadId },
      },
    ];
    const ports = selectScopedRuntimePorts({
      environments: envs,
      serversByEnvironment: new Map([[ENV_LOCAL, servers]]),
      projects: [
        {
          environmentId: ENV_LOCAL,
          id: "proj-1",
          title: "t3-extend",
          workspaceRoot: "/Users/alice/projects/t3-extend",
        },
      ],
      threads: [
        {
          environmentId: ENV_LOCAL,
          id: "th-2",
          projectId: "proj-1",
          title: "WIP thread",
          branch: "feat/wip",
          worktreePath: "/wt/active",
          archivedAt: null,
        },
        {
          environmentId: ENV_LOCAL,
          id: "th-archived",
          projectId: "proj-1",
          title: "Archived thread",
          branch: "feat/old",
          worktreePath: "/wt/old",
          archivedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
      filterEnvironmentId: null,
    });

    // Foreign thread IDs (official T3 Code, another dev server, inherited apps) are excluded.
    expect(ports.map((p) => [p.port, p.orphan, p.projectName])).toEqual([
      [3001, true, "t3-extend"],
      [5173, false, "t3-extend"],
    ]);

    const projects = collectRuntimeProjects({
      worktrees: items.worktrees,
      orphanBranches: items.orphanBranches,
      ports,
      caches: items.caches,
    });
    expect(projects).toHaveLength(1);
    expect(projects[0]?.name).toBe("t3-extend");
    expect(projects[0]?.worktreeCount).toBe(2);
    expect(projects[0]?.safeWorktreeCount).toBe(1);
    expect(projects[0]?.orphanBranchCount).toBe(1);
    expect(projects[0]?.cacheCount).toBe(1);
    expect(projects[0]?.safeCacheCount).toBe(1);
    expect(projects[0]?.reclaimableCount).toBe(3);
    expect(projects[0]?.portCount).toBe(2);
    expect(projects[0]?.totalBytes).toBe(3_250_000);
    expect(shortenHomePath("/Users/alice/projects/t3-extend")).toBe("~/projects/t3-extend");

    const overview = summarizeRuntimeOverview({
      worktrees: items.worktrees,
      orphanBranches: items.orphanBranches,
      headlessBrowsers: items.headlessBrowsers,
      ports,
      caches: items.caches,
    });

    expect(overview.safeWorktreeCount).toBe(1);
    expect(overview.activeWorktreeCount).toBe(1);
    expect(overview.safeCacheCount).toBe(2);
    expect(overview.cautionCacheCount).toBe(1);
    expect(overview.reclaimableCacheBytes).toBe(750_000);
    expect(overview.cautionCacheBytes).toBe(2_500_000);
    expect(overview.reclaimableDiskBytes).toBe(1_750_000);
    expect(overview.orphanBrowserCount).toBe(1);
    expect(overview.orphanBrowserBytes).toBe(700_000_000);
    expect(overview.orphanPortCount).toBe(1);
    expect(overview.hasAnySafeCleanup).toBe(true);

    // Safe caches alone also enable one-click safe cleanup.
    const cachesOnlyOverview = summarizeRuntimeOverview({
      worktrees: [],
      orphanBranches: [],
      headlessBrowsers: [],
      ports: [],
      caches: items.caches.filter((c) => c.status === "safe"),
    });
    expect(cachesOnlyOverview.hasAnySafeCleanup).toBe(true);

    // Caches inside a retained worktree must not be double-counted in project or total disk bytes.
    const nestedWtCache = {
      ...items.caches[0]!,
      id: "ws:/wt/active:vite-cache",
      workspacePath: "/wt/active",
      bytes: 300_000,
      status: "protected" as const,
      lockReason: "active-workspace" as const,
      selectionKey: `cache:${ENV_LOCAL}:ws:/wt/active:vite-cache`,
    };
    const withNested = [...items.caches, nestedWtCache];
    const projectsWithNested = collectRuntimeProjects({
      worktrees: items.worktrees,
      orphanBranches: items.orphanBranches,
      ports,
      caches: withNested,
    });
    expect(projectsWithNested[0]?.totalBytes).toBe(3_250_000);
    const disk = diskProjects({
      environmentId: ENV_LOCAL,
      projects: [],
      runtime: { worktrees: items.worktrees, caches: withNested },
    });
    expect(disk.map((p) => [p.title, p.bytes])).toEqual([
      ["t3-extend", 3_250_000],
      [null, 3_000_000],
    ]);
    expect(disk[0]?.details.map((d) => [d.source, d.bytes])).toEqual([
      ["worktree", 3_000_000],
      ["workspace", 250_000],
    ]);
    const overviewWithNested = summarizeRuntimeOverview({
      worktrees: items.worktrees,
      orphanBranches: items.orphanBranches,
      headlessBrowsers: items.headlessBrowsers,
      ports,
      caches: withNested,
    });
    expect(overviewWithNested.totalDiskBytes).toBe(overview.totalDiskBytes);
    expect(overviewWithNested.totalCacheBytes).toBe(overview.totalCacheBytes + 300_000);

    // Backward-compatible decoding for older servers omitting `caches` and `cleanedCaches`.
    const legacySnapshot = decodeSnapshot({
      scannedAt: "2026-12-24T06:00:00.000Z",
      idleBrowserReclaimEnabled: true,
      idleBrowserTimeoutMinutes: 10,
      worktrees: [],
      orphanBranches: [],
      headlessBrowsers: [],
    });
    expect(legacySnapshot.caches).toEqual([]);

    const legacyCleanResult = decodeCleanSafeResult({
      removedWorktrees: 1,
      deletedBranches: 0,
      killedBrowsers: 0,
      stoppedPorts: 0,
      diskBytesFreed: 1024,
      memoryBytesFreed: 0,
      failures: [],
    });
    expect(legacyCleanResult.cleanedCaches).toBe(0);

    // Ports alone never enable one-click safe cleanup.
    const portsOnlyOverview = summarizeRuntimeOverview({
      worktrees: [],
      orphanBranches: [],
      headlessBrowsers: [],
      ports,
    });
    expect(portsOnlyOverview.orphanPortCount).toBe(1);
    expect(portsOnlyOverview.hasAnySafeCleanup).toBe(false);

    expect(formatCompactDuration(45)).toBe("<1m");
    expect(formatCompactDuration(7200)).toBe("2h");
  });
});
