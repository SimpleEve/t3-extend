// fork: project breakdown for a single environment's resource panel.
import type {
  DiscoveredLocalServer,
  EnvironmentId,
  ForkRuntimeSnapshot,
  ResourceTelemetryProcess,
  ServerProvider,
  TerminalSummary,
} from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName } from "../../state/providerInstanceDisplay.ts";
import {
  HEADLESS_ENGINE_BRANDS,
  makeProjectKey,
  makeWorktreeDiskKey,
  type RuntimePortThreadInfo,
  type RuntimeProjectMeta,
} from "../runtime/summary.ts";

export type ResourceSort = "cpu" | "bytes";
type Source =
  | "app"
  | "agent"
  | "terminal"
  | "service"
  | "browser"
  | "unknown"
  | "worktree"
  | "workspace"
  | "toolchain"
  | "t3-runtime";
interface Usage {
  key: string;
  bytes: number;
  cpu: number | null;
  count: number;
  incomplete: boolean;
}
export interface ResourceDetail extends Usage {
  source: Source;
  label: string;
  context: string;
  sharedAgent: boolean;
}
export interface ResourceProject extends Usage {
  title: string | null;
  details: ResourceDetail[];
}
type Owner = { threadId: string | null; source: Source; label: string; key: string };
type Sample = Pick<
  ResourceTelemetryProcess,
  "identity" | "ppid" | "name" | "category" | "agentRoot" | "cpuPercent" | "residentBytes"
>;
type Environment = {
  environmentId: EnvironmentId;
  projects: readonly Pick<RuntimeProjectMeta, "environmentId" | "id" | "title">[];
};

function projectTitles(input: Environment) {
  return new Map(
    input.projects
      .filter((p) => p.environmentId === input.environmentId)
      .map((p) => [p.id, p.title]),
  );
}

function collect() {
  const rows = new Map<string, ResourceProject>();
  const details = new Map<string, ResourceDetail>();
  function add(
    project: string | null,
    title: string | null,
    owner: Owner,
    context: string,
    bytes: number | null,
    cpu: number | null,
  ) {
    const key = project === null ? "shared" : "project:" + project;
    let row = rows.get(key);
    const initial = { bytes: 0, cpu: cpu === null ? null : 0, count: 0, incomplete: false };
    if (!row) {
      row = { key, title, details: [], ...initial };
      rows.set(key, row);
    }
    const detailKey = key + "\0" + owner.key;
    let detail = details.get(detailKey);
    if (!detail) {
      detail = {
        key: detailKey,
        source: owner.source,
        label: owner.label,
        context,
        sharedAgent: owner.source === "agent" && owner.threadId === null,
        ...initial,
      };
      details.set(detailKey, detail);
      row.details.push(detail);
    }
    for (const item of [row, detail]) {
      item.count++;
      item.bytes += bytes ?? 0;
      item.incomplete ||= bytes === null;
      if (item.cpu !== null && cpu !== null) item.cpu += cpu;
    }
  }
  return { add, rows };
}

function sorted(
  rows: ReadonlyMap<string, ResourceProject>,
  sort: ResourceSort,
  descending: boolean,
) {
  const compare = (a: Usage, b: Usage) =>
    ((a[sort] ?? 0) - (b[sort] ?? 0)) * (descending ? -1 : 1) || a.key.localeCompare(b.key);
  const projects = [...rows.values()].filter((p) => p.title !== null).sort(compare);
  const shared = rows.get("shared");
  if (shared) projects.push(shared);
  for (const project of projects) project.details.sort(compare);
  return projects;
}

const agentNames: Readonly<Record<string, string>> = {
  codex: "Codex",
  claude: "Claude",
  cursor: "Cursor",
  acp: "ACP",
  pi: "Pi",
  opencode: "OpenCode",
  muse: "Muse",
};
const app: Owner = { threadId: null, source: "app", label: "", key: "app" };

export function runningProjects(
  input: Environment & {
    processes: readonly Sample[];
    cpuCount: number;
    threads: readonly (Pick<
      RuntimePortThreadInfo,
      "environmentId" | "id" | "projectId" | "title"
    > & { readonly providerInstanceId?: string })[];
    providers: readonly Pick<ServerProvider, "driver" | "instanceId" | "displayName">[];
    terminals: readonly Pick<TerminalSummary, "threadId" | "pid" | "label" | "status">[];
    servers: readonly DiscoveredLocalServer[];
    runtime: Pick<ForkRuntimeSnapshot, "headlessBrowsers" | "scannedAt"> | null;
    sort: ResourceSort;
    descending: boolean;
  },
) {
  const names = projectTitles(input);
  const threads = new Map(
    input.threads.filter((t) => t.environmentId === input.environmentId).map((t) => [t.id, t]),
  );
  const byPid = new Map(input.processes.map((p) => [p.identity.pid, p]));
  const owners = new Map<number, Owner>();
  for (const p of input.processes) {
    const pid = p.identity.pid;
    if (p.agentRoot) {
      const { agent, threadId } = p.agentRoot;
      const instance = threadId === null ? undefined : threads.get(threadId)?.providerInstanceId;
      const provider = instance
        ? input.providers.find(
            (p) => p.instanceId === instance && (agent === "acp" || agent === p.driver),
          )
        : undefined;
      owners.set(pid, {
        source: "agent",
        threadId,
        label: provider
          ? resolveProviderInstanceDisplayName(provider)
          : (agentNames[agent] ?? agent),
        key: "agent:" + pid,
      });
    } else if (
      p.category === "server" ||
      p.category === "resource-monitor" ||
      p.category.startsWith("electron-")
    ) {
      owners.set(pid, app);
    }
  }
  for (const t of input.terminals) {
    if (t.status !== "running" || t.pid === null || owners.has(t.pid)) continue;
    owners.set(t.pid, {
      source: "terminal",
      threadId: t.threadId,
      label: t.label,
      key: "terminal:" + t.pid,
    });
  }
  for (const server of input.servers) {
    const pid = server.pid;
    const threadId = server.terminal?.threadId ?? server.agent?.threadId;
    if (pid === null || !threadId || owners.has(pid)) continue;
    const name = server.processName ?? byPid.get(pid)?.name ?? "";
    owners.set(pid, {
      source: "service",
      threadId,
      label: name + " :" + server.port,
      key: "service:" + pid,
    });
  }
  if (input.runtime) {
    const scannedAt = Date.parse(input.runtime.scannedAt);
    for (const browser of input.runtime.headlessBrowsers) {
      const { pid, threadId, engine } = browser;
      const proc = byPid.get(pid);
      if (
        !proc ||
        threadId === null ||
        proc.identity.startTimeMs > scannedAt ||
        owners.get(pid) === app
      )
        continue;
      owners.set(pid, {
        source: "browser",
        threadId,
        label: engine === "t3-preview" ? "" : HEADLESS_ENGINE_BRANDS[engine],
        key: "browser:" + pid,
      });
    }
  }

  // The nearest explicit owner wins, even inside a shared agent. Never walk through the server.
  function ownerOf(process: Sample) {
    const chain: number[] = [];
    let cursor = process;
    let owner: Owner | undefined;
    while (true) {
      const pid = cursor.identity.pid;
      owner = owners.get(pid);
      if (owner || pid === cursor.ppid || chain.length >= byPid.size) break;
      chain.push(pid);
      const parent = byPid.get(cursor.ppid);
      if (
        !parent ||
        parent.category === "server" ||
        parent.identity.startTimeMs > cursor.identity.startTimeMs
      )
        break;
      cursor = parent;
    }
    owner ??= {
      source: "unknown",
      threadId: null,
      label: cursor.name,
      key: "unknown:" + cursor.name,
    };
    for (const pid of chain) owners.set(pid, owner);
    return owner;
  }

  const { add, rows } = collect();
  for (const p of byPid.values()) {
    const owner = ownerOf(p);
    const thread = owner.threadId === null ? undefined : threads.get(owner.threadId);
    const title = thread ? names.get(thread.projectId) : undefined;
    const cpu = input.cpuCount > 0 ? p.cpuPercent / input.cpuCount : null;
    add(
      title && thread ? thread.projectId : null,
      title || null,
      owner,
      thread?.title ?? "",
      p.residentBytes,
      cpu,
    );
  }
  return sorted(rows, input.sort, input.descending);
}

export function diskProjects(
  input: Environment & { runtime: Pick<ForkRuntimeSnapshot, "worktrees" | "caches"> },
) {
  const { add, rows } = collect();
  const names = projectTitles(input);
  const measured = new Set<string>();
  const { environmentId } = input;
  for (const wt of input.runtime.worktrees) {
    if (wt.bytes !== null) measured.add(makeWorktreeDiskKey(environmentId, wt.worktreePath));
    add(
      makeProjectKey(environmentId, wt.projectId, wt.repositoryPath),
      names.get(wt.projectId ?? "") ?? wt.projectName,
      { key: "worktree", label: "", source: "worktree", threadId: null },
      "",
      wt.bytes,
      null,
    );
  }
  for (const cache of input.runtime.caches ?? []) {
    if (
      cache.scope === "workspace" &&
      cache.workspacePath !== null &&
      measured.has(makeWorktreeDiskKey(environmentId, cache.workspacePath))
    )
      continue;
    const title =
      cache.scope === "workspace" ? (names.get(cache.projectId ?? "") ?? cache.projectName) : null;
    const project = title
      ? makeProjectKey(environmentId, cache.projectId, cache.repositoryPath ?? cache.id)
      : null;
    add(
      project,
      title || null,
      { source: cache.scope, threadId: null, label: "", key: cache.scope },
      "",
      cache.bytes,
      null,
    );
  }
  return sorted(rows, "bytes", true);
}
