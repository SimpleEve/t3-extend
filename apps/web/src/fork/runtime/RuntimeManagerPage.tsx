// fork: AppRouteModal split-view manager for Worktrees, Branches, Ports & Headless Browsers.
import { useAtomValue } from "@effect/atom-react";
import {
  HEADLESS_ENGINE_BRANDS,
  RUNTIME_AGENT_SOURCE_LABEL,
  formatCompactAge,
  formatCompactDuration,
  groupWorktreesByProject,
  shortenHomePath,
  type RuntimeProjectSummary,
  type ScopedRuntimeBranch,
  type ScopedRuntimeBrowser,
  type ScopedRuntimeCache,
  type ScopedRuntimePort,
  type ScopedRuntimeWorktree,
} from "@t3tools/client-runtime/fork/runtime/summary";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ForkRuntimeHeadlessEngine,
  type ForkRuntimeWorktreeLockReason,
  type ForkRuntimeWorktreeMergeKind,
  OFFICIAL_APP_NAME,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CableIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DatabaseIcon,
  EyeIcon,
  FolderIcon,
  GhostIcon,
  GitBranchIcon,
  GlobeIcon,
  LayoutGridIcon,
  LockIcon,
  MoreHorizontalIcon,
  PlugIcon,
  ServerIcon,
  ShieldCheckIcon,
  SquareIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { AppRouteModal, AppRouteModalClose } from "../../components/AppRouteModal";
import { openDiscoveredPort } from "../../components/preview/openDiscoveredPort";
import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { ScrollArea } from "../../components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { Switch } from "../../components/ui/switch";
import { toastManager } from "../../components/ui/toast";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useT } from "../../hooks/useT";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import {
  canForwardPorts,
  findPortForward,
  forwardPort,
  stopPortForward,
  usePortForwards,
} from "../../state/portForwards";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { BoardProjectBadge, type BoardProjectVisual } from "../board/BoardProjectBadge";
import { cacheKindLabel, cacheScopeLabel } from "./cacheLabels";
import { RuntimeCachesView } from "./RuntimeCachesView";
import {
  forkRuntimeCommands,
  refreshForkRuntimeEnvironment,
  refreshForkRuntimeEnvironments,
  useMultiEnvironmentRuntime,
} from "./runtimeStore";

export type RuntimeManagerTab = "quick" | "worktrees" | "caches" | "ports" | "browsers";
type WorktreeFilter = "all" | "safe" | "locked";

const ALL_ENVIRONMENTS_VALUE = "__all__";

function mergeLabel(
  kind: ForkRuntimeWorktreeMergeKind,
  prNumber: number | null,
  t: ReturnType<typeof useT>,
): string | null {
  switch (kind) {
    case "pr-merged":
      return prNumber !== null ? t("Merged PR #{number}", { number: prNumber }) : t("Merged");
    case "merged":
      return t("Merged to base");
    case "squash-merged":
      return t("Squash merged");
    case "gone":
      return t("Remote branch gone");
    case "unmerged":
      return null;
  }
}

function engineLabel(engine: ForkRuntimeHeadlessEngine, t: ReturnType<typeof useT>): string {
  return engine === "t3-preview" ? t("T3 Preview") : HEADLESS_ENGINE_BRANDS[engine];
}

function lockReasonLabel(
  reason: ForkRuntimeWorktreeLockReason,
  wt: ScopedRuntimeWorktree,
  t: ReturnType<typeof useT>,
): string {
  switch (reason) {
    case "active-thread":
      return t("Active thread running");
    case "active-terminal":
      return t("Open terminal session");
    case "uncommitted-changes":
      return t("{count} uncommitted changes", { count: wt.dirtyFileCount });
    case "unpushed-commits":
      return t("{count} unpushed commits", { count: wt.unpushedCommitCount });
    case "shared-official":
      return t("Shared with {app}", { app: OFFICIAL_APP_NAME });
    case "main-checkout":
      return t("Main checkout");
  }
}

function lockReasonTooltip(wt: ScopedRuntimeWorktree, t: ReturnType<typeof useT>): string {
  const parts: string[] = [];
  for (const reason of wt.lockReasons) {
    parts.push(lockReasonLabel(reason, wt, t));
  }
  if (parts.length === 0 && wt.mergeKind === "unmerged") {
    parts.push(t("Branch has not been merged yet"));
  }
  return parts.join(" · ");
}

function primaryWorktreeStatus(
  wt: ScopedRuntimeWorktree,
  t: ReturnType<typeof useT>,
): { readonly label: string; readonly tone: "safe" | "active" | "warn" | "muted" } {
  const merged = mergeLabel(wt.mergeKind, wt.prNumber, t);
  if (wt.status === "safe") {
    return { label: merged ?? t("Merged"), tone: "safe" };
  }
  if (wt.lockReasons.includes("active-thread")) {
    return { label: t("Active thread running"), tone: "active" };
  }
  if (wt.lockReasons.includes("active-terminal")) {
    return { label: t("Open terminal session"), tone: "active" };
  }
  if (wt.dirtyFileCount > 0) {
    return {
      label: t("{count} uncommitted changes", { count: wt.dirtyFileCount }),
      tone: "warn",
    };
  }
  if (wt.unpushedCommitCount > 0) {
    return {
      label: t("{count} unpushed commits", { count: wt.unpushedCommitCount }),
      tone: "warn",
    };
  }
  if (wt.lockReasons.includes("shared-official")) {
    return { label: t("Shared with {app}", { app: OFFICIAL_APP_NAME }), tone: "muted" };
  }
  return { label: t("Not merged yet"), tone: "muted" };
}

function folderBasename(rawPath: string): string {
  return rawPath.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? rawPath;
}

function SelectionCheckbox(props: {
  readonly checked: boolean;
  readonly ariaLabel: string;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.checked}
      aria-label={props.ariaLabel}
      onClick={props.onToggle}
      className={cn(
        "flex size-3.75 cursor-pointer items-center justify-center rounded-xs border transition-colors",
        props.checked
          ? "border-foreground bg-foreground text-background"
          : "border-muted-foreground/55 bg-transparent hover:border-foreground",
      )}
    >
      {props.checked ? <CheckIcon className="size-2.5" strokeWidth={2.5} /> : null}
    </button>
  );
}

function RuntimePortRow(props: {
  readonly entry: ScopedRuntimePort;
  readonly showProjectName: boolean;
  readonly projectVisual: BoardProjectVisual | null;
  readonly forwardLocalPort: number | null;
  readonly canForward: boolean;
  readonly busyKey: string | null;
  readonly onOpenPreview: (entry: ScopedRuntimePort) => void;
  readonly onToggleForward: (entry: ScopedRuntimePort, forwarded: boolean) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: string) => void;
  readonly onStopPort: (entry: ScopedRuntimePort) => void;
}) {
  const t = useT();
  const { entry } = props;
  const canOperatePreview = useEnvironmentScope(entry.environmentId, AuthPreviewOperateScope);
  const canStopServer = useAtomValue(
    previewEnvironment.stopLocalServer.permissionAtom(entry.environmentId),
  );
  const isRowBusy = props.busyKey === entry.key || props.busyKey === `fwd:${entry.key}`;
  const subtitleParts = [
    entry.branch ?? entry.worktreeName,
    entry.threadTitle || null,
    !entry.isLocalEnvironment ? entry.environmentLabel : null,
    props.forwardLocalPort !== null
      ? t("Forwarded :{port}", { port: props.forwardLocalPort })
      : null,
  ].filter((part): part is string => Boolean(part));

  return (
    <div className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35">
      <div className="flex items-center justify-center">
        <span
          className={cn("size-1.5 rounded-full", entry.orphan ? "bg-warning" : "bg-success")}
          aria-hidden
        />
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
            :{entry.port}
          </span>
          {props.showProjectName && entry.projectName ? (
            <BoardProjectBadge
              projectLabel={entry.projectName}
              visual={props.projectVisual}
              size="xs"
              className="shrink-0 text-xs font-semibold"
            />
          ) : null}
          {entry.processName ? (
            <span className="font-mono text-xs text-muted-foreground">{entry.processName}</span>
          ) : null}
          {entry.orphan ? (
            <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-3xs font-medium text-warning-foreground">
              <GhostIcon className="size-2.5" aria-hidden />
              <span>{t("Archived thread")}</span>
            </span>
          ) : (
            <span className="text-xs font-medium text-info-foreground">
              {entry.source === "terminal" ? t("Terminal") : RUNTIME_AGENT_SOURCE_LABEL}
            </span>
          )}
        </div>
        {subtitleParts.length > 0 ? (
          <p className="truncate text-2xs text-muted-foreground">{subtitleParts.join(" · ")}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-0.5">
        {canOperatePreview ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={t("Open in preview")}
                onClick={() => props.onOpenPreview(entry)}
              >
                <EyeIcon className="size-3.5" />
              </Button>
            }
            label={t("Open in preview")}
          />
        ) : null}
        {props.canForward ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={
                  props.forwardLocalPort !== null
                    ? t("Stop forwarding")
                    : t("Forward to this machine")
                }
                disabled={props.busyKey !== null}
                onClick={() => props.onToggleForward(entry, props.forwardLocalPort !== null)}
              >
                <CableIcon
                  className={cn("size-3.5", props.forwardLocalPort !== null && "text-primary")}
                />
              </Button>
            }
            label={
              props.forwardLocalPort !== null ? t("Stop forwarding") : t("Forward to this machine")
            }
          />
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("Open thread")}
              onClick={() => props.onOpenThread(entry.environmentId, entry.threadRef.threadId)}
            >
              <ArrowUpRightIcon className="size-3.5" />
            </Button>
          }
          label={entry.threadTitle || t("Open thread")}
        />
        {canStopServer && entry.pid !== null ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-destructive"
                aria-label={t("Stop server")}
                disabled={props.busyKey !== null}
                onClick={() => props.onStopPort(entry)}
              >
                {isRowBusy ? <Spinner size="xs" /> : <SquareIcon className="size-3 fill-current" />}
              </Button>
            }
            label={t("Stop server")}
          />
        ) : null}
      </div>
    </div>
  );
}

export function RuntimeManagerPage(props: {
  readonly initialTab?: RuntimeManagerTab | undefined;
  readonly initialEnvironmentId?: EnvironmentId | null | undefined;
}) {
  const t = useT();
  const messages = useMessages();
  const navigate = useNavigate();
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  const { environments: allEnvironments } = useEnvironments();

  const [tab, setTab] = useState<RuntimeManagerTab>(props.initialTab ?? "quick");
  const [filterEnvId, setFilterEnvId] = useState<EnvironmentId | null>(
    props.initialEnvironmentId ?? null,
  );
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [wtFilter, setWtFilter] = useState<WorktreeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [deleteBranchWithWt, setDeleteBranchWithWt] = useState(true);
  const [branchesExpanded, setBranchesExpanded] = useState(true);
  const [collapsedQuickSections, setCollapsedQuickSections] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Opt-out selection for Quick Clean and Worktrees: every safe item is pre-selected by default
  // so users immediately see what One-Click Clean will reclaim, and can uncheck any item.
  const [excludedKeys, setExcludedKeys] = useState<ReadonlySet<string>>(() => new Set());
  // Opt-in selection for heavy/caution caches so slow-to-rebuild artifacts are never silently wiped.
  const [includedCautionKeys, setIncludedCautionKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [forceTarget, setForceTarget] = useState<ScopedRuntimeWorktree | null>(null);
  const [cautionConfirmTargets, setCautionConfirmTargets] = useState<
    readonly ScopedRuntimeCache[] | null
  >(null);

  const view = useMultiEnvironmentRuntime(filterEnvId);
  const forwards = usePortForwards();
  const allProjects = useProjects();

  const projectVisualByKey = new Map<string, BoardProjectVisual>();
  for (const proj of allProjects) {
    const visual: BoardProjectVisual = { primary: proj, fallbacks: [] };
    projectVisualByKey.set(`${proj.environmentId}:${proj.id}`, visual);
    projectVisualByKey.set(`${proj.environmentId}:${proj.workspaceRoot}`, visual);
  }
  const visualForProject = (
    projectKey: string,
    environmentId: EnvironmentId,
    repositoryPath?: string | null,
  ): BoardProjectVisual | null =>
    projectVisualByKey.get(projectKey) ??
    (repositoryPath
      ? (projectVisualByKey.get(`${environmentId}:${repositoryPath}`) ?? null)
      : null);

  const removeWorktreeCmd = useAtomCommand(forkRuntimeCommands.removeWorktree, {
    reportFailure: false,
  });
  const deleteBranchCmd = useAtomCommand(forkRuntimeCommands.deleteBranch, {
    reportFailure: false,
  });
  const killBrowserCmd = useAtomCommand(forkRuntimeCommands.killHeadlessBrowser, {
    reportFailure: false,
  });
  const cleanOrphanBrowsersCmd = useAtomCommand(forkRuntimeCommands.cleanOrphanBrowsers, {
    reportFailure: false,
  });
  const cleanCachesCmd = useAtomCommand(forkRuntimeCommands.cleanCaches, {
    reportFailure: false,
  });
  const cleanSafeCmd = useAtomCommand(forkRuntimeCommands.cleanSafe, { reportFailure: false });
  const setIdleReclaimCmd = useAtomCommand(forkRuntimeCommands.setIdleBrowserReclaim, {
    reportFailure: false,
  });
  const stopServerCmd = useAtomCommand(previewEnvironment.stopLocalServer, {
    reportFailure: false,
  });
  const openPreviewCmd = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openInEditorCmd = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });

  const primaryEnvId = filterEnvId ?? view.environments[0]?.environmentId ?? null;
  const canForwardOnPrimary = useEnvironmentScope(primaryEnvId, AuthTerminalOperateScope);

  // Derive active project filter so switching environments never leaves a stale project key.
  const activeProject: RuntimeProjectSummary | null =
    selectedProjectKey !== null
      ? (view.projects.find((proj) => proj.key === selectedProjectKey) ?? null)
      : null;
  const effectiveProjectKey = activeProject?.key ?? null;

  const projectWorktrees =
    effectiveProjectKey === null
      ? view.worktrees
      : view.worktrees.filter((wt) => wt.projectKey === effectiveProjectKey);
  const projectOrphanBranches =
    effectiveProjectKey === null
      ? view.orphanBranches
      : view.orphanBranches.filter((br) => br.projectKey === effectiveProjectKey);
  const projectPorts =
    effectiveProjectKey === null
      ? view.ports
      : view.ports.filter((port) => port.projectKey === effectiveProjectKey);
  const projectCaches =
    effectiveProjectKey === null
      ? view.caches
      : view.caches.filter(
          (cache) => cache.scope === "workspace" && cache.projectKey === effectiveProjectKey,
        );

  // Headless browsers and runtime caches are machine-scoped, so Quick Clean includes them under "All projects".
  const quickSafeWorktrees = projectWorktrees.filter((wt) => wt.status === "safe");
  const quickLockedWorktrees = projectWorktrees.filter((wt) => wt.status !== "safe");
  const quickOrphanBranches = projectOrphanBranches;
  const quickSafeCaches = projectCaches.filter((cache) => cache.status === "safe");
  const quickCautionCaches = projectCaches.filter((cache) => cache.status === "caution");
  const quickCautionCacheBytes = quickCautionCaches.reduce((sum, cache) => sum + cache.bytes, 0);
  const globalSafeRuntimeCaches = view.caches.filter(
    (cache) => cache.scope !== "workspace" && cache.status === "safe",
  );
  const globalSafeRuntimeCacheBytes = globalSafeRuntimeCaches.reduce(
    (sum, cache) => sum + cache.bytes,
    0,
  );
  const allOrphanBrowsers = view.headlessBrowsers.filter((b) => b.status === "orphan");
  const quickOrphanBrowsers = effectiveProjectKey === null ? allOrphanBrowsers : [];

  const isSelected = (selectionKey: string) => !excludedKeys.has(selectionKey);
  const toggleSelection = (selectionKey: string) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(selectionKey)) next.delete(selectionKey);
      else next.add(selectionKey);
      return next;
    });
  };
  const includeKeys = (keys: readonly string[]) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      for (const key of keys) next.delete(key);
      return next;
    });
  };
  const excludeKeys = (keys: readonly string[]) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      for (const key of keys) next.add(key);
      return next;
    });
  };

  const isCacheChecked = (cache: ScopedRuntimeCache) => {
    if (cache.status === "safe") return !excludedKeys.has(cache.selectionKey);
    if (cache.status === "caution") return includedCautionKeys.has(cache.selectionKey);
    return false;
  };
  const toggleCacheSelection = (cache: ScopedRuntimeCache) => {
    if (cache.status === "safe") {
      toggleSelection(cache.selectionKey);
    } else if (cache.status === "caution") {
      setIncludedCautionKeys((prev) => {
        const next = new Set(prev);
        if (next.has(cache.selectionKey)) next.delete(cache.selectionKey);
        else next.add(cache.selectionKey);
        return next;
      });
    }
  };
  const selectSafeCaches = (caches: readonly ScopedRuntimeCache[]) => {
    includeKeys(caches.filter((c) => c.status === "safe").map((c) => c.selectionKey));
  };
  const clearCacheSelection = (caches: readonly ScopedRuntimeCache[]) => {
    const safeKeys = caches.filter((c) => c.status === "safe").map((c) => c.selectionKey);
    const cautionKeys = caches.filter((c) => c.status === "caution").map((c) => c.selectionKey);
    if (safeKeys.length > 0) excludeKeys(safeKeys);
    if (cautionKeys.length > 0) {
      setIncludedCautionKeys((prev) => {
        const next = new Set(prev);
        for (const key of cautionKeys) next.delete(key);
        return next;
      });
    }
  };

  const checkedQuickWorktrees = quickSafeWorktrees.filter((wt) => isSelected(wt.selectionKey));
  const checkedQuickBranches = quickOrphanBranches.filter((br) => isSelected(br.selectionKey));
  const checkedQuickCaches = quickSafeCaches.filter((cache) => isSelected(cache.selectionKey));
  const checkedQuickBrowsers = quickOrphanBrowsers.filter((b) => isSelected(b.selectionKey));
  const checkedQuickCount =
    checkedQuickWorktrees.length +
    checkedQuickBranches.length +
    checkedQuickCaches.length +
    checkedQuickBrowsers.length;
  const checkedQuickDiskBytes =
    checkedQuickWorktrees.reduce((sum, wt) => sum + (wt.bytes ?? 0), 0) +
    checkedQuickCaches.reduce((sum, cache) => sum + cache.bytes, 0);
  const checkedQuickRamBytes = checkedQuickBrowsers.reduce((sum, b) => sum + b.rssBytes, 0);

  const allQuickKeys = [
    ...quickSafeWorktrees.map((wt) => wt.selectionKey),
    ...quickOrphanBranches.map((br) => br.selectionKey),
    ...quickSafeCaches.map((cache) => cache.selectionKey),
    ...quickOrphanBrowsers.map((b) => b.selectionKey),
  ];
  const allQuickChecked = allQuickKeys.length > 0 && allQuickKeys.every((key) => isSelected(key));

  // Search filtering for Worktrees & branches view
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const searchedWorktrees =
    normalizedSearch.length === 0
      ? projectWorktrees
      : projectWorktrees.filter((wt) =>
          `${wt.projectName} ${wt.branch ?? ""} ${wt.threadTitle ?? ""} ${wt.worktreePath}`
            .toLowerCase()
            .includes(normalizedSearch),
        );
  const searchedOrphanBranches =
    normalizedSearch.length === 0
      ? projectOrphanBranches
      : projectOrphanBranches.filter((br) =>
          `${br.projectName} ${br.branch}`.toLowerCase().includes(normalizedSearch),
        );
  const worktreeGroups = groupWorktreesByProject(searchedWorktrees, wtFilter);
  const checkedWorktreesTabItems = quickSafeWorktrees.filter((wt) => isSelected(wt.selectionKey));
  const checkedBranchesTabItems = quickOrphanBranches.filter((br) => isSelected(br.selectionKey));
  const checkedWorktreesTabCount = checkedWorktreesTabItems.length + checkedBranchesTabItems.length;
  const checkedWorktreesTabBytes = checkedWorktreesTabItems.reduce(
    (sum, wt) => sum + (wt.bytes ?? 0),
    0,
  );

  const isQuickSectionExpanded = (sectionId: string) => !collapsedQuickSections.has(sectionId);
  const toggleQuickSection = (sectionId: string) => {
    setCollapsedQuickSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  // Aggregate counts for left sidebar navigation badges (environment-wide)
  const projectTotalBytes = view.projects.reduce((sum, proj) => sum + proj.totalBytes, 0);
  const navQuickCount =
    view.overview.safeWorktreeCount +
    view.overview.orphanBranchCount +
    view.overview.safeCacheCount +
    view.overview.orphanBrowserCount;

  const reportError = (title: string, error: unknown) => {
    toastManager.add({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    });
  };

  const openThread = (environmentId: EnvironmentId, threadId: string) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId as never)),
    });
  };

  const openFolder = async (environmentId: EnvironmentId, worktreePath: string) => {
    const result = await openInEditorCmd({
      environmentId,
      input: { cwd: worktreePath, editor: "file-manager" },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(t("Could not open folder"), squashAtomCommandFailure(result));
    }
  };

  const handleDeleteWorktree = async (wt: ScopedRuntimeWorktree, force: boolean) => {
    if (busyKey !== null) return;
    setBusyKey(wt.selectionKey);
    const result = await removeWorktreeCmd({
      environmentId: wt.environmentId,
      input: {
        repositoryPath: wt.repositoryPath,
        worktreePath: wt.worktreePath,
        deleteBranch: deleteBranchWithWt,
        force,
      },
    });
    setBusyKey(null);
    setForceTarget(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportError(t("Could not remove worktree"), squashAtomCommandFailure(result));
      }
      return;
    }
    if (!result.value.removed) {
      toastManager.add({
        type: "error",
        title: t("Could not remove worktree"),
        description: result.value.reason ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Removed {name}", { name: wt.branch ?? folderBasename(wt.worktreePath) }),
      description:
        result.value.bytesFreed > 0
          ? t("Freed {size}", { size: formatBytes(result.value.bytesFreed) })
          : undefined,
    });
    refreshForkRuntimeEnvironment(wt.environmentId);
  };

  const handleDeleteBranch = async (br: ScopedRuntimeBranch) => {
    if (busyKey !== null) return;
    setBusyKey(br.selectionKey);
    const result = await deleteBranchCmd({
      environmentId: br.environmentId,
      input: { repositoryPath: br.repositoryPath, branch: br.branch, force: false },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportError(t("Could not delete branch"), squashAtomCommandFailure(result));
      }
      return;
    }
    if (!result.value.deleted) {
      toastManager.add({
        type: "error",
        title: t("Could not delete branch"),
        description: result.value.reason ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Deleted branch {name}", { name: br.branch }),
    });
    refreshForkRuntimeEnvironment(br.environmentId);
  };

  const executeCheckedCleanup = async (input: {
    readonly worktrees: readonly ScopedRuntimeWorktree[];
    readonly branches: readonly ScopedRuntimeBranch[];
    readonly caches: readonly ScopedRuntimeCache[];
    readonly browsers: readonly ScopedRuntimeBrowser[];
    readonly busyTag: string;
  }) => {
    if (busyKey !== null) return;
    if (
      input.worktrees.length === 0 &&
      input.branches.length === 0 &&
      input.caches.length === 0 &&
      input.browsers.length === 0
    ) {
      return;
    }
    setBusyKey(input.busyTag);

    const byEnv = new Map<
      EnvironmentId,
      {
        worktreePaths: string[];
        branches: Array<{ repositoryPath: string; branch: string }>;
        cacheIds: string[];
        browsers: ScopedRuntimeBrowser[];
      }
    >();
    const ensureEnv = (envId: EnvironmentId) => {
      let bucket = byEnv.get(envId);
      if (!bucket) {
        bucket = { worktreePaths: [], branches: [], cacheIds: [], browsers: [] };
        byEnv.set(envId, bucket);
      }
      return bucket;
    };
    for (const wt of input.worktrees) {
      ensureEnv(wt.environmentId).worktreePaths.push(wt.worktreePath);
    }
    for (const br of input.branches) {
      ensureEnv(br.environmentId).branches.push({
        repositoryPath: br.repositoryPath,
        branch: br.branch,
      });
    }
    for (const cache of input.caches) {
      ensureEnv(cache.environmentId).cacheIds.push(cache.id);
    }
    for (const browser of input.browsers) {
      ensureEnv(browser.environmentId).browsers.push(browser);
    }

    let removedWorktrees = 0;
    let deletedBranches = 0;
    let cleanedCaches = 0;
    let killedBrowsers = 0;
    let diskBytesFreed = 0;
    let memoryBytesFreed = 0;
    const failures: string[] = [];

    for (const [envId, payload] of byEnv.entries()) {
      const envAllOrphanBrowsers = allOrphanBrowsers.filter((b) => b.environmentId === envId);
      const cleanAllEnvBrowsers =
        payload.browsers.length > 0 && payload.browsers.length === envAllOrphanBrowsers.length;

      if (
        payload.worktreePaths.length > 0 ||
        payload.branches.length > 0 ||
        payload.cacheIds.length > 0 ||
        cleanAllEnvBrowsers
      ) {
        const result = await cleanSafeCmd({
          environmentId: envId,
          input: {
            worktreePaths: payload.worktreePaths,
            branches: payload.branches,
            cacheIds: payload.cacheIds,
            deleteBranchesWithWorktrees: deleteBranchWithWt,
            includeOrphanBrowsers: cleanAllEnvBrowsers,
          },
        });
        if (result._tag === "Success") {
          removedWorktrees += result.value.removedWorktrees;
          deletedBranches += result.value.deletedBranches;
          cleanedCaches += result.value.cleanedCaches;
          killedBrowsers += result.value.killedBrowsers;
          diskBytesFreed += result.value.diskBytesFreed;
          memoryBytesFreed += result.value.memoryBytesFreed;
          failures.push(...result.value.failures);
        } else if (!isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          failures.push(failure instanceof Error ? failure.message : String(failure));
        }
      }

      if (!cleanAllEnvBrowsers && payload.browsers.length > 0) {
        for (const browser of payload.browsers) {
          const res = await killBrowserCmd({
            environmentId: envId,
            input: { pid: browser.pid, force: false },
          });
          if (res._tag === "Success") {
            if (res.value.killed) {
              killedBrowsers++;
              memoryBytesFreed += res.value.bytesFreed;
            } else if (res.value.reason) {
              failures.push(`${browser.name}: ${res.value.reason}`);
            }
          } else if (!isAtomCommandInterrupted(res)) {
            const failure = squashAtomCommandFailure(res);
            failures.push(failure instanceof Error ? failure.message : String(failure));
          }
        }
      }
    }

    setBusyKey(null);
    refreshForkRuntimeEnvironments([...byEnv.keys()]);

    const summaryParts = [
      diskBytesFreed > 0 ? t("Disk +{size}", { size: formatBytes(diskBytesFreed) }) : null,
      memoryBytesFreed > 0 ? t("Memory +{size}", { size: formatBytes(memoryBytesFreed) }) : null,
      removedWorktrees > 0 ? t("{count} worktrees", { count: removedWorktrees }) : null,
      deletedBranches > 0 ? t("{count} branches", { count: deletedBranches }) : null,
      cleanedCaches > 0 ? t("{count} caches", { count: cleanedCaches }) : null,
      killedBrowsers > 0 ? t("{count} browsers", { count: killedBrowsers }) : null,
    ].filter(Boolean);

    toastManager.add({
      type: failures.length > 0 && summaryParts.length === 0 ? "error" : "success",
      title:
        failures.length > 0 && summaryParts.length === 0
          ? t("Cleanup failed")
          : t("Safe cleanup finished"),
      description: summaryParts.length > 0 ? summaryParts.join(" · ") : (failures[0] ?? undefined),
    });
  };

  const executeCleanCaches = async (
    targets: readonly ScopedRuntimeCache[],
    allowCaution: boolean,
    busyTag: string,
  ) => {
    if (busyKey !== null || targets.length === 0) return;
    setBusyKey(busyTag);

    const byEnv = new Map<EnvironmentId, string[]>();
    for (const cache of targets) {
      let list = byEnv.get(cache.environmentId);
      if (!list) {
        list = [];
        byEnv.set(cache.environmentId, list);
      }
      list.push(cache.id);
    }

    let cleanedCount = 0;
    let diskBytesFreed = 0;
    const failures: string[] = [];

    for (const [envId, cacheIds] of byEnv.entries()) {
      const result = await cleanCachesCmd({
        environmentId: envId,
        input: { cacheIds, allowCaution },
      });
      if (result._tag === "Success") {
        cleanedCount += result.value.cleanedCount;
        diskBytesFreed += result.value.diskBytesFreed;
        failures.push(...result.value.failures);
      } else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        failures.push(failure instanceof Error ? failure.message : String(failure));
      }
    }

    setBusyKey(null);
    setCautionConfirmTargets(null);
    if (cleanedCount > 0) {
      setIncludedCautionKeys((prev) => {
        const next = new Set(prev);
        for (const target of targets) next.delete(target.selectionKey);
        return next;
      });
    }
    refreshForkRuntimeEnvironments([...byEnv.keys()]);

    const summaryParts = [
      diskBytesFreed > 0 ? t("Freed {size}", { size: formatBytes(diskBytesFreed) }) : null,
      cleanedCount > 0 ? t("{count} caches", { count: cleanedCount }) : null,
    ].filter(Boolean);

    toastManager.add({
      type: failures.length > 0 && cleanedCount === 0 ? "error" : "success",
      title:
        failures.length > 0 && cleanedCount === 0
          ? t("Could not clean cache")
          : t("Cache cleanup finished"),
      description: summaryParts.length > 0 ? summaryParts.join(" · ") : (failures[0] ?? undefined),
    });
  };

  const requestCleanCaches = (targets: readonly ScopedRuntimeCache[], busyTag: string) => {
    if (targets.length === 0 || busyKey !== null) return;
    if (targets.some((cache) => cache.status === "caution")) {
      setCautionConfirmTargets(targets);
      return;
    }
    void executeCleanCaches(targets, false, busyTag);
  };

  const handleStopPort = async (portEntry: ScopedRuntimePort) => {
    if (busyKey !== null || portEntry.pid === null) return;
    setBusyKey(portEntry.key);
    const result = await stopServerCmd({
      environmentId: portEntry.environmentId,
      input: { pid: portEntry.pid, port: portEntry.port },
    });
    setBusyKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(t("Could not stop server"), squashAtomCommandFailure(result));
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Stopped :{port}", { port: portEntry.port }),
    });
    refreshForkRuntimeEnvironment(portEntry.environmentId);
  };

  const handleStopWorktreePort = async (wt: ScopedRuntimeWorktree, portNumber: number) => {
    const match = view.ports.find(
      (entry) => entry.environmentId === wt.environmentId && entry.port === portNumber,
    );
    if (!match) return;
    await handleStopPort(match);
  };

  const handleOpenPortPreview = async (portEntry: ScopedRuntimePort) => {
    const result = await openDiscoveredPort({
      threadRef: portEntry.threadRef,
      port: portEntry.server,
      openPreview: openPreviewCmd,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportError(t("Unable to open preview"), squashAtomCommandFailure(result));
    }
  };

  const handleToggleForward = async (portEntry: ScopedRuntimePort, forwarded: boolean) => {
    if (busyKey !== null) return;
    setBusyKey(`fwd:${portEntry.key}`);
    const op = forwarded
      ? stopPortForward(portEntry.environmentId, portEntry.port)
      : forwardPort(portEntry.environmentId, portEntry.port, messages);
    await op.catch((error: unknown) => reportError(t("Could not forward port"), error));
    setBusyKey(null);
  };

  const handleKillBrowser = async (browser: ScopedRuntimeBrowser) => {
    if (busyKey !== null) return;
    setBusyKey(browser.key);
    const result = await killBrowserCmd({
      environmentId: browser.environmentId,
      input: { pid: browser.pid, force: false },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportError(t("Could not stop headless browser"), squashAtomCommandFailure(result));
      }
      return;
    }
    if (!result.value.killed) {
      toastManager.add({
        type: "error",
        title: t("Could not stop headless browser"),
        description: result.value.reason ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: t("Stopped {name}", { name: browser.name }),
      description:
        result.value.bytesFreed > 0
          ? t("Freed {size}", { size: formatBytes(result.value.bytesFreed) })
          : undefined,
    });
    refreshForkRuntimeEnvironment(browser.environmentId);
  };

  const handleCleanOrphanBrowsers = async () => {
    if (busyKey !== null || view.overview.orphanBrowserCount === 0) return;
    setBusyKey("clean-orphans");
    const targetEnvIds =
      filterEnvId !== null ? [filterEnvId] : view.environments.map((e) => e.environmentId);

    let killedCount = 0;
    let bytesFreed = 0;
    for (const envId of targetEnvIds) {
      const result = await cleanOrphanBrowsersCmd({ environmentId: envId, input: {} });
      if (result._tag === "Success") {
        killedCount += result.value.killedCount;
        bytesFreed += result.value.bytesFreed;
      }
    }
    setBusyKey(null);
    refreshForkRuntimeEnvironments(targetEnvIds);
    toastManager.add({
      type: "success",
      title: t("Cleaned {count} orphan headless browsers", { count: killedCount }),
      description:
        bytesFreed > 0 ? t("Freed {size}", { size: formatBytes(bytesFreed) }) : undefined,
    });
  };

  const handleToggleIdleReclaim = async (enabled: boolean) => {
    const targetEnvIds =
      filterEnvId !== null ? [filterEnvId] : view.environments.map((e) => e.environmentId);
    for (const envId of targetEnvIds) {
      await setIdleReclaimCmd({
        environmentId: envId,
        input: { enabled, timeoutMinutes: view.idleBrowserTimeoutMinutes },
      });
    }
    refreshForkRuntimeEnvironments(targetEnvIds);
  };

  const selectedEnvLabel =
    filterEnvId === null
      ? t("All machines ({count})", { count: view.environments.length })
      : (view.environments.find((e) => e.environmentId === filterEnvId)?.label ??
        t("All machines"));

  const viewTitle =
    tab === "quick"
      ? t("Quick clean")
      : tab === "worktrees"
        ? t("Worktrees & branches")
        : tab === "caches"
          ? t("Caches")
          : tab === "ports"
            ? t("Running ports")
            : t("Headless browsers");

  const headerSubtitle =
    tab === "quick"
      ? t(
          "Everything listed below is verified safe to remove; uncheck any item before running cleanup.",
        )
      : tab === "worktrees"
        ? t(
            "Inspect all worktrees by project, open folders, jump to threads, or force-remove protected checkouts.",
          )
        : tab === "caches"
          ? t(
              "Identify rebuildable build caches, runtime leftovers, and developer toolchain caches across workspaces and machines.",
            )
          : tab === "ports"
            ? t("Local servers started by threads or terminals in this environment.")
            : t(
                "Only detects headless and automated test browsers; never touches your personal browser.",
              );

  const quickSummaryParts = [
    checkedQuickWorktrees.length > 0
      ? t("{count} merged worktrees", { count: checkedQuickWorktrees.length })
      : null,
    checkedQuickBranches.length > 0
      ? t("{count} orphan branches", { count: checkedQuickBranches.length })
      : null,
    checkedQuickCaches.length > 0
      ? t("{count} caches", { count: checkedQuickCaches.length })
      : null,
    checkedQuickBrowsers.length > 0
      ? t("{count} orphan headless browsers", { count: checkedQuickBrowsers.length })
      : null,
  ].filter(Boolean);

  return (
    <AppRouteModal label={t("Workspaces & Runtime")}>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        {/* Left Navigation & Project Filter Sidebar */}
        <aside className="flex shrink-0 flex-col border-b border-border/75 bg-muted/35 sm:w-58 sm:border-r sm:border-b-0">
          <div className="flex flex-col gap-3 p-3">
            {view.environments.length > 1 ? (
              <Select
                value={filterEnvId ?? ALL_ENVIRONMENTS_VALUE}
                onValueChange={(value) =>
                  setFilterEnvId(
                    !value || value === ALL_ENVIRONMENTS_VALUE ? null : (value as EnvironmentId),
                  )
                }
              >
                <SelectTrigger size="compact" variant="default">
                  <SelectValue>{selectedEnvLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL_ENVIRONMENTS_VALUE}>
                    {t("All machines ({count})", { count: view.environments.length })}
                  </SelectItem>
                  {view.environments.map((env) => (
                    <SelectItem key={env.environmentId} value={env.environmentId}>
                      {env.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}

            {/* Views */}
            <nav aria-label={t("Runtime views")} className="flex flex-col gap-0.5">
              <div className="px-2 pb-1 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("Views")}
              </div>
              <button
                type="button"
                aria-current={tab === "quick" ? "page" : undefined}
                onClick={() => setTab("quick")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  tab === "quick"
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <Trash2Icon className="size-3.5 shrink-0 opacity-80" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("Quick clean")}</span>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                  {navQuickCount > 0 ? (
                    <span className="size-1.5 rounded-full bg-success" aria-hidden />
                  ) : null}
                  <span>{navQuickCount}</span>
                </span>
              </button>

              <button
                type="button"
                aria-current={tab === "worktrees" ? "page" : undefined}
                onClick={() => setTab("worktrees")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  tab === "worktrees"
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <GitBranchIcon className="size-3.5 shrink-0 opacity-80" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("Worktrees & branches")}</span>
                <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                  {view.worktrees.length + view.orphanBranches.length}
                </span>
              </button>

              <button
                type="button"
                aria-current={tab === "caches" ? "page" : undefined}
                onClick={() => setTab("caches")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  tab === "caches"
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <DatabaseIcon className="size-3.5 shrink-0 opacity-80" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("Caches")}</span>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                  {view.overview.safeCacheCount > 0 ? (
                    <span className="size-1.5 rounded-full bg-success" aria-hidden />
                  ) : null}
                  <span>{view.caches.length}</span>
                </span>
              </button>

              <button
                type="button"
                aria-current={tab === "ports" ? "page" : undefined}
                onClick={() => setTab("ports")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  tab === "ports"
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <PlugIcon className="size-3.5 shrink-0 opacity-80" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("Running ports")}</span>
                <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                  {view.ports.length}
                </span>
              </button>

              <button
                type="button"
                aria-current={tab === "browsers" ? "page" : undefined}
                onClick={() => setTab("browsers")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  tab === "browsers"
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <GlobeIcon className="size-3.5 shrink-0 opacity-80" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("Headless browsers")}</span>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                  {view.overview.orphanBrowserCount > 0 ? (
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                  ) : null}
                  <span>{view.headlessBrowsers.length}</span>
                </span>
              </button>
            </nav>
          </div>

          {/* Filter by Project */}
          <div className="flex min-h-0 flex-1 flex-col border-t border-border/60">
            <div className="flex items-center justify-between gap-2 px-5 pt-3 pb-1.5 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
              <span>{t("Filter by project")}</span>
              {projectTotalBytes > 0 ? (
                <span className="font-mono font-medium tabular-nums">
                  {formatBytes(projectTotalBytes)}
                </span>
              ) : null}
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-0.5 px-3 pb-3">
                <button
                  type="button"
                  aria-pressed={effectiveProjectKey === null}
                  onClick={() => setSelectedProjectKey(null)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                    effectiveProjectKey === null
                      ? "bg-accent font-semibold text-foreground"
                      : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  <LayoutGridIcon className="size-3.5 shrink-0 opacity-75" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{t("All projects")}</span>
                  <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                    {view.projects.length}
                  </span>
                </button>

                {view.projects.map((proj) => {
                  const active = effectiveProjectKey === proj.key;
                  const metaText =
                    proj.totalBytes > 0
                      ? formatBytes(proj.totalBytes)
                      : proj.portCount > 0
                        ? t("{count} ports", { count: proj.portCount })
                        : String(proj.worktreeCount + proj.orphanBranchCount);
                  return (
                    <button
                      key={proj.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedProjectKey(proj.key);
                        if (tab === "browsers") setTab("quick");
                      }}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                        active
                          ? "bg-accent font-semibold text-foreground"
                          : "text-foreground/85 hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <BoardProjectBadge
                          projectLabel={proj.name}
                          visual={visualForProject(
                            proj.key,
                            proj.environmentId,
                            proj.repositoryPath,
                          )}
                          size="xs"
                          className={cn("text-xs", active && "font-semibold")}
                        />
                        {!proj.isLocalEnvironment ? (
                          <span className="truncate pl-5 text-3xs font-normal text-muted-foreground">
                            {proj.environmentLabel}
                          </span>
                        ) : null}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums text-muted-foreground">
                        {proj.reclaimableCount > 0 ? (
                          <span className="size-1.5 rounded-full bg-success" aria-hidden />
                        ) : null}
                        <span>{metaText}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </ScrollArea>
          </div>
        </aside>

        {/* Right Main Content Pane */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {/* Header */}
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border/75 px-5 py-3">
            <div className="min-w-0">
              <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
                {activeProject !== null && tab !== "browsers" ? (
                  <>
                    <BoardProjectBadge
                      projectLabel={activeProject.name}
                      visual={visualForProject(
                        activeProject.key,
                        activeProject.environmentId,
                        activeProject.repositoryPath,
                      )}
                      size="sm"
                      className="shrink-0 text-sm font-semibold"
                    />
                    <span className="text-muted-foreground/50" aria-hidden>
                      ·
                    </span>
                  </>
                ) : null}
                <span className="truncate">{viewTitle}</span>
              </h1>
              <p className="mt-0.5 truncate text-2xs text-muted-foreground">{headerSubtitle}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("Refresh")}
                    disabled={view.isLoading}
                    onClick={view.refreshAll}
                  >
                    <RefreshIcon size="xs" refreshing={view.isLoading} />
                  </Button>
                }
                label={t("Refresh")}
              />
              <AppRouteModalClose />
            </div>
          </header>

          {/* VIEW 1: Quick Clean (Default landing view) */}
          {tab === "quick" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/75 bg-muted/25 px-5 py-3.5">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-3">
                    <span className="inline-flex items-baseline gap-1.5">
                      <span
                        className={cn(
                          "font-mono text-lg font-bold tabular-nums tracking-tight",
                          checkedQuickDiskBytes > 0 ? "text-success" : "text-foreground",
                        )}
                      >
                        {formatBytes(checkedQuickDiskBytes)}
                      </span>
                      <span className="text-xs text-muted-foreground">{t("reclaimable disk")}</span>
                    </span>
                    {checkedQuickRamBytes > 0 ? (
                      <>
                        <span className="text-border" aria-hidden>
                          |
                        </span>
                        <span className="inline-flex items-baseline gap-1.5">
                          <span className="font-mono text-lg font-bold tabular-nums tracking-tight text-warning-foreground">
                            {formatBytes(checkedQuickRamBytes)}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {t("reclaimable RAM")}
                          </span>
                        </span>
                      </>
                    ) : null}
                  </div>
                  <p className="text-2xs text-muted-foreground">
                    {view.isLoading && !view.hasLoaded
                      ? t("Scanning workspaces…")
                      : quickSummaryParts.length > 0
                        ? t("Will clean: {items}", { items: quickSummaryParts.join(" · ") })
                        : allQuickKeys.length > 0
                          ? t("All items deselected; check items below to clean")
                          : t("Everything in this scope is clean")}
                  </p>
                </div>

                <Button
                  size="sm"
                  variant="default"
                  disabled={checkedQuickCount === 0 || busyKey !== null}
                  onClick={() =>
                    void executeCheckedCleanup({
                      worktrees: checkedQuickWorktrees,
                      branches: checkedQuickBranches,
                      caches: checkedQuickCaches,
                      browsers: checkedQuickBrowsers,
                      busyTag: "quick-clean",
                    })
                  }
                >
                  {busyKey === "quick-clean" ? (
                    <Spinner size="xs" />
                  ) : (
                    <Trash2Icon className="size-3.5" aria-hidden />
                  )}
                  <span>{t("Quick clean ({count})", { count: checkedQuickCount })}</span>
                </Button>
              </div>

              <ScrollArea className="min-h-0 flex-1">
                {view.isLoading && !view.hasLoaded ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
                    <Spinner size="sm" />
                    <span>{t("Scanning workspaces…")}</span>
                  </div>
                ) : (
                  <div>
                    {/* Section A: Merged safe worktrees */}
                    {quickSafeWorktrees.length > 0 ? (
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-5 py-2 text-2xs">
                          <button
                            type="button"
                            aria-expanded={isQuickSectionExpanded("worktrees")}
                            onClick={() => toggleQuickSection("worktrees")}
                            className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-semibold text-foreground"
                          >
                            {isQuickSectionExpanded("worktrees") ? (
                              <ChevronDownIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            ) : (
                              <ChevronRightIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            )}
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-success"
                              aria-hidden
                            />
                            <span className="truncate">
                              {t("Merged worktrees ({count})", {
                                count: quickSafeWorktrees.length,
                              })}
                            </span>
                            <span className="shrink-0 font-mono font-normal tabular-nums text-muted-foreground">
                              {formatBytes(
                                quickSafeWorktrees.reduce((sum, wt) => sum + (wt.bytes ?? 0), 0),
                              )}
                            </span>
                          </button>
                          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-2xs text-muted-foreground">
                            <Switch
                              checked={deleteBranchWithWt}
                              onCheckedChange={(checked) => setDeleteBranchWithWt(Boolean(checked))}
                              aria-label={t("Also delete merged local branch")}
                            />
                            <span>{t("Also delete local branch")}</span>
                          </label>
                        </div>

                        {isQuickSectionExpanded("worktrees") ? (
                          <div className="divide-y divide-border/50">
                            {quickSafeWorktrees.map((wt) => {
                              const checked = isSelected(wt.selectionKey);
                              const mergedText = mergeLabel(wt.mergeKind, wt.prNumber, t);
                              const age = formatCompactAge(wt.lastActivityAt, nowMs);
                              return (
                                <div
                                  key={wt.selectionKey}
                                  className={cn(
                                    "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3.25rem] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35",
                                    checked && "bg-success/[0.04]",
                                  )}
                                >
                                  <SelectionCheckbox
                                    checked={checked}
                                    ariaLabel={t("Select {name}", {
                                      name: wt.branch ?? wt.worktreePath,
                                    })}
                                    onToggle={() => toggleSelection(wt.selectionKey)}
                                  />
                                  <div className="flex min-w-0 flex-col gap-0.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                      {effectiveProjectKey === null ? (
                                        <>
                                          <BoardProjectBadge
                                            projectLabel={wt.projectName}
                                            visual={visualForProject(
                                              wt.projectKey,
                                              wt.environmentId,
                                              wt.repositoryPath,
                                            )}
                                            size="xs"
                                            className="shrink-0 text-xs font-semibold"
                                          />
                                          <span
                                            className="text-xs text-muted-foreground/45"
                                            aria-hidden
                                          >
                                            /
                                          </span>
                                        </>
                                      ) : null}
                                      <span className="truncate font-mono text-xs font-medium text-foreground">
                                        {wt.branch ?? folderBasename(wt.worktreePath)}
                                      </span>
                                      {mergedText ? (
                                        <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-success">
                                          <PullRequestGlyph.merged className="size-3" aria-hidden />
                                          <span>{mergedText}</span>
                                        </span>
                                      ) : null}
                                    </div>
                                    <p className="truncate text-2xs text-muted-foreground">
                                      {wt.threadTitle
                                        ? t("Thread: {title}", { title: wt.threadTitle })
                                        : shortenHomePath(wt.worktreePath)}
                                    </p>
                                  </div>
                                  <span className="text-right font-mono text-xs tabular-nums text-foreground">
                                    {wt.bytes !== null ? formatBytes(wt.bytes) : "-"}
                                  </span>
                                  <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                                    {age}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Section B: Merged orphan local branches */}
                    {quickOrphanBranches.length > 0 ? (
                      <div>
                        <div className="flex items-center justify-between gap-2 border-y border-border/60 bg-muted/35 px-5 py-2 text-2xs">
                          <button
                            type="button"
                            aria-expanded={isQuickSectionExpanded("branches")}
                            onClick={() => toggleQuickSection("branches")}
                            className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-semibold text-foreground"
                          >
                            {isQuickSectionExpanded("branches") ? (
                              <ChevronDownIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            ) : (
                              <ChevronRightIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            )}
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-success"
                              aria-hidden
                            />
                            <span className="truncate">
                              {t("Merged orphan local branches ({count})", {
                                count: quickOrphanBranches.length,
                              })}
                            </span>
                            <span className="shrink-0 font-normal text-muted-foreground">
                              {t("No checkout folder")}
                            </span>
                          </button>
                        </div>
                        {isQuickSectionExpanded("branches") ? (
                          <div className="divide-y divide-border/50">
                            {quickOrphanBranches.map((br) => {
                              const checked = isSelected(br.selectionKey);
                              const mergedText = mergeLabel(br.mergeKind, br.prNumber, t);
                              const age = formatCompactAge(br.lastCommitAt, nowMs);
                              return (
                                <div
                                  key={br.selectionKey}
                                  className={cn(
                                    "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3.25rem] items-center gap-3 px-5 py-2 transition-colors hover:bg-muted/35",
                                    checked && "bg-success/[0.04]",
                                  )}
                                >
                                  <SelectionCheckbox
                                    checked={checked}
                                    ariaLabel={t("Select {name}", { name: br.branch })}
                                    onToggle={() => toggleSelection(br.selectionKey)}
                                  />
                                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                    {effectiveProjectKey === null ? (
                                      <>
                                        <BoardProjectBadge
                                          projectLabel={br.projectName}
                                          visual={visualForProject(
                                            br.projectKey,
                                            br.environmentId,
                                            br.repositoryPath,
                                          )}
                                          size="xs"
                                          className="shrink-0 text-xs font-semibold"
                                        />
                                        <span
                                          className="text-xs text-muted-foreground/45"
                                          aria-hidden
                                        >
                                          /
                                        </span>
                                      </>
                                    ) : null}
                                    <span className="truncate font-mono text-xs font-medium text-foreground">
                                      {br.branch}
                                    </span>
                                    {mergedText ? (
                                      <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-success">
                                        <PullRequestGlyph.merged className="size-3" aria-hidden />
                                        <span>{mergedText}</span>
                                      </span>
                                    ) : null}
                                  </div>
                                  <span className="text-right text-2xs text-muted-foreground">
                                    {t("Local branch")}
                                  </span>
                                  <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                                    {age}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Section C: Safe cleanable caches */}
                    {quickSafeCaches.length > 0 ? (
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 bg-muted/35 px-5 py-2 text-2xs">
                          <button
                            type="button"
                            aria-expanded={isQuickSectionExpanded("caches")}
                            onClick={() => toggleQuickSection("caches")}
                            className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-semibold text-foreground"
                          >
                            {isQuickSectionExpanded("caches") ? (
                              <ChevronDownIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            ) : (
                              <ChevronRightIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            )}
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-success"
                              aria-hidden
                            />
                            <span className="truncate">
                              {t("Cleanable caches ({count})", { count: quickSafeCaches.length })}
                            </span>
                            <span className="shrink-0 font-mono font-normal tabular-nums text-muted-foreground">
                              {formatBytes(
                                quickSafeCaches.reduce((sum, cache) => sum + cache.bytes, 0),
                              )}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setTab("caches")}
                            className="shrink-0 cursor-pointer font-medium text-info-foreground hover:underline"
                          >
                            {t("All caches")} ›
                          </button>
                        </div>

                        {isQuickSectionExpanded("caches") ? (
                          <div className="divide-y divide-border/50">
                            {quickSafeCaches.map((cache) => {
                              const checked = isSelected(cache.selectionKey);
                              const label = cacheKindLabel(cache.kind, t);
                              const age = formatCompactAge(cache.lastModifiedAt, nowMs);
                              const displayPath =
                                cache.scope === "workspace"
                                  ? cache.displayPath
                                  : shortenHomePath(cache.displayPath);
                              return (
                                <div
                                  key={cache.selectionKey}
                                  className={cn(
                                    "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3.25rem] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35",
                                    checked && "bg-success/[0.04]",
                                  )}
                                >
                                  <SelectionCheckbox
                                    checked={checked}
                                    ariaLabel={t("Select {name}", { name: label })}
                                    onToggle={() => toggleSelection(cache.selectionKey)}
                                  />
                                  <div className="flex min-w-0 flex-col gap-0.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                      {cache.scope === "workspace" &&
                                      cache.projectName !== null &&
                                      cache.projectKey !== null &&
                                      effectiveProjectKey === null ? (
                                        <>
                                          <BoardProjectBadge
                                            projectLabel={cache.projectName}
                                            visual={visualForProject(
                                              cache.projectKey,
                                              cache.environmentId,
                                              cache.repositoryPath,
                                            )}
                                            size="xs"
                                            className="shrink-0 text-xs font-semibold"
                                          />
                                          <span
                                            className="text-xs text-muted-foreground/45"
                                            aria-hidden
                                          >
                                            /
                                          </span>
                                        </>
                                      ) : cache.scope !== "workspace" ? (
                                        <span className="inline-flex shrink-0 items-center rounded bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
                                          {cacheScopeLabel(cache.scope, t)}
                                        </span>
                                      ) : null}
                                      <span className="truncate text-xs font-medium text-foreground">
                                        {label}
                                      </span>
                                      <span className="shrink-0 text-2xs font-medium text-success">
                                        {t("Safe to clean")}
                                      </span>
                                    </div>
                                    <p className="truncate font-mono text-2xs text-muted-foreground">
                                      {displayPath}
                                      {cache.itemCount > 1
                                        ? ` · ${t("{count} items", { count: cache.itemCount })}`
                                        : ""}
                                      {!cache.isLocalEnvironment
                                        ? ` · ${cache.environmentLabel}`
                                        : ""}
                                    </p>
                                  </div>
                                  <span className="text-right font-mono text-xs tabular-nums text-foreground">
                                    {formatBytes(cache.bytes)}
                                  </span>
                                  <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                                    {age}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Section D: Orphan headless test browsers */}
                    {quickOrphanBrowsers.length > 0 ? (
                      <div>
                        <div className="flex items-center justify-between gap-2 border-y border-border/60 bg-muted/35 px-5 py-2 text-2xs">
                          <button
                            type="button"
                            aria-expanded={isQuickSectionExpanded("browsers")}
                            onClick={() => toggleQuickSection("browsers")}
                            className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-semibold text-foreground"
                          >
                            {isQuickSectionExpanded("browsers") ? (
                              <ChevronDownIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            ) : (
                              <ChevronRightIcon
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                            )}
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-warning"
                              aria-hidden
                            />
                            <span className="truncate">
                              {t("Orphan headless browsers ({count})", {
                                count: quickOrphanBrowsers.length,
                              })}
                            </span>
                            <span className="shrink-0 font-normal text-muted-foreground">
                              {t("User browsers excluded")}
                            </span>
                          </button>
                        </div>
                        {isQuickSectionExpanded("browsers") ? (
                          <div className="divide-y divide-border/50">
                            {quickOrphanBrowsers.map((browser) => {
                              const checked = isSelected(browser.selectionKey);
                              return (
                                <div
                                  key={browser.key}
                                  className={cn(
                                    "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3.25rem] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35",
                                    checked && "bg-warning/[0.04]",
                                  )}
                                >
                                  <SelectionCheckbox
                                    checked={checked}
                                    ariaLabel={t("Select {name}", { name: browser.name })}
                                    onToggle={() => toggleSelection(browser.selectionKey)}
                                  />
                                  <div className="flex min-w-0 flex-col gap-0.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                      <span className="truncate font-mono text-xs font-semibold text-foreground">
                                        {browser.name}
                                      </span>
                                      <span className="text-2xs font-medium text-warning-foreground">
                                        {t("Orphan · test exited")}
                                      </span>
                                    </div>
                                    <p className="truncate text-2xs text-muted-foreground">
                                      {engineLabel(browser.engine, t)}
                                      {" · "}
                                      {t("{count} proc", { count: browser.processCount })}
                                      {!browser.isLocalEnvironment
                                        ? ` · ${browser.environmentLabel}`
                                        : ""}
                                    </p>
                                  </div>
                                  <span className="text-right font-mono text-xs font-medium tabular-nums text-warning-foreground">
                                    {formatBytes(browser.rssBytes)}
                                  </span>
                                  <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                                    {formatCompactDuration(browser.uptimeSeconds)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Global safe runtime caches notice when scoped to a single project */}
                    {effectiveProjectKey !== null && globalSafeRuntimeCaches.length > 0 ? (
                      <div className="flex items-center justify-between gap-2 border-t border-border/55 bg-success/[0.04] px-5 py-2.5 text-2xs text-muted-foreground">
                        <span>
                          {t(
                            "{count} runtime caches ({size}) are also cleanable across this machine",
                            {
                              count: globalSafeRuntimeCaches.length,
                              size: formatBytes(globalSafeRuntimeCacheBytes),
                            },
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProjectKey(null);
                            setTab("caches");
                          }}
                          className="cursor-pointer font-medium text-info-foreground hover:underline"
                        >
                          {t("Inspect caches")} ›
                        </button>
                      </div>
                    ) : null}

                    {/* Global orphan browsers notice when scoped to a single project */}
                    {effectiveProjectKey !== null && allOrphanBrowsers.length > 0 ? (
                      <div className="flex items-center justify-between gap-2 border-t border-border/55 bg-warning/[0.04] px-5 py-2.5 text-2xs text-muted-foreground">
                        <span>
                          {t("{count} orphan headless browsers are running across this machine", {
                            count: allOrphanBrowsers.length,
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() => setTab("browsers")}
                          className="cursor-pointer font-medium text-info-foreground hover:underline"
                        >
                          {t("Inspect browsers")} ›
                        </button>
                      </div>
                    ) : null}

                    {/* Clean empty state */}
                    {allQuickKeys.length === 0 ? (
                      <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                        <CheckCircle2Icon className="size-5 text-success" aria-hidden />
                        <span className="font-medium text-foreground">
                          {t("Everything in this scope is clean")}
                        </span>
                        <span className="text-2xs text-muted-foreground">
                          {t(
                            "No merged worktrees, orphan branches, cleanable caches, or lingering headless browsers",
                          )}
                        </span>
                      </div>
                    ) : null}

                    {/* Heavy / opt-in caches summary banner */}
                    {quickCautionCaches.length > 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-5 py-2.5 text-2xs text-muted-foreground">
                        <span>
                          {t(
                            "{count} heavy build or toolchain caches ({size}) are excluded from Quick Clean by default",
                            {
                              count: quickCautionCaches.length,
                              size: formatBytes(quickCautionCacheBytes),
                            },
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => setTab("caches")}
                          className="cursor-pointer font-medium text-info-foreground hover:underline"
                        >
                          {t("Inspect caches")} ›
                        </button>
                      </div>
                    ) : null}

                    {/* Protected summary banner */}
                    {quickLockedWorktrees.length > 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-5 py-2.5 text-2xs text-muted-foreground">
                        <span>
                          {t(
                            "Automatically protected and skipped {count} worktrees (dirty, unpushed, or active)",
                            { count: quickLockedWorktrees.length },
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setTab("worktrees");
                            setWtFilter("locked");
                          }}
                          className="cursor-pointer font-medium text-info-foreground hover:underline"
                        >
                          {t("View protected")} ›
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </ScrollArea>

              <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/75 bg-muted/30 px-5 py-2.5 text-2xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-2">
                  {allQuickKeys.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          allQuickChecked ? excludeKeys(allQuickKeys) : includeKeys(allQuickKeys)
                        }
                        className="cursor-pointer font-medium text-info-foreground hover:underline"
                      >
                        {allQuickChecked
                          ? t("Deselect all")
                          : t("Select all safe items ({count})", { count: allQuickKeys.length })}
                      </button>
                      <span className="text-muted-foreground/45" aria-hidden>
                        ·
                      </span>
                    </>
                  ) : null}
                  <span>
                    {t(
                      "Only checked items above are cleaned; protected checkouts and personal browsers are never touched.",
                    )}
                  </span>
                </div>
              </footer>
            </>
          ) : null}

          {/* VIEW 2: Worktrees & branches */}
          {tab === "worktrees" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-muted/25 px-5 py-2">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div className="w-52 max-w-full">
                    <Input
                      size="sm"
                      value={searchQuery}
                      placeholder={t("Search branches, threads, paths…")}
                      onChange={(event) => setSearchQuery(event.target.value)}
                    />
                  </div>
                  <div className="inline-flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      aria-pressed={wtFilter === "all"}
                      onClick={() => setWtFilter("all")}
                      className={cn(
                        "cursor-pointer border-b-2 py-1 font-medium transition-colors",
                        wtFilter === "all"
                          ? "border-foreground text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t("All")}{" "}
                      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                        {searchedWorktrees.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={wtFilter === "safe"}
                      onClick={() => setWtFilter("safe")}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 border-b-2 py-1 font-medium transition-colors",
                        wtFilter === "safe"
                          ? "border-foreground text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span className="size-1.5 rounded-full bg-success" aria-hidden />
                      <span>{t("Reclaimable")}</span>
                      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                        {searchedWorktrees.filter((w) => w.status === "safe").length}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={wtFilter === "locked"}
                      onClick={() => setWtFilter("locked")}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 border-b-2 py-1 font-medium transition-colors",
                        wtFilter === "locked"
                          ? "border-foreground text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span className="size-1.5 rounded-full bg-muted-foreground/60" aria-hidden />
                      <span>{t("Protected")}</span>
                      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                        {searchedWorktrees.filter((w) => w.status !== "safe").length}
                      </span>
                    </button>
                  </div>
                </div>

                <label className="inline-flex cursor-pointer items-center gap-2 text-2xs text-muted-foreground">
                  <Switch
                    checked={deleteBranchWithWt}
                    onCheckedChange={(checked) => setDeleteBranchWithWt(Boolean(checked))}
                    aria-label={t("Also delete merged local branch")}
                  />
                  <span>{t("Also delete local branch")}</span>
                </label>
              </div>

              <ScrollArea className="min-h-0 flex-1">
                {view.isLoading && !view.hasLoaded ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
                    <Spinner size="sm" />
                    <span>{t("Scanning workspaces…")}</span>
                  </div>
                ) : (
                  <div>
                    {worktreeGroups.map((group) => {
                      const groupSafeKeys = group.items
                        .filter((wt) => wt.status === "safe")
                        .map((wt) => wt.selectionKey);
                      return (
                        <div key={group.key}>
                          {effectiveProjectKey === null ? (
                            <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/40 px-5 py-2.5">
                              <div className="flex min-w-0 items-center gap-2">
                                <BoardProjectBadge
                                  projectLabel={group.projectName}
                                  visual={visualForProject(
                                    group.key,
                                    group.environmentId,
                                    group.repositoryPath,
                                  )}
                                  size="sm"
                                  className="text-sm font-semibold"
                                />
                                <span className="hidden truncate font-mono text-2xs text-muted-foreground md:inline">
                                  {shortenHomePath(group.repositoryPath)}
                                </span>
                                {!group.isLocalEnvironment ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                                    <ServerIcon className="size-3" aria-hidden />
                                    <span>{group.environmentLabel}</span>
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex shrink-0 items-center gap-3 text-2xs">
                                <span className="font-mono tabular-nums text-muted-foreground">
                                  {formatBytes(group.totalBytes)}
                                </span>
                                {groupSafeKeys.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => includeKeys(groupSafeKeys)}
                                    className="cursor-pointer font-medium text-info-foreground hover:underline"
                                  >
                                    {t("Select reclaimable ({count})", {
                                      count: groupSafeKeys.length,
                                    })}
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          ) : null}

                          <div className="divide-y divide-border/50">
                            {group.items.map((wt) => {
                              const isSafe = wt.status === "safe";
                              const checked = isSafe && isSelected(wt.selectionKey);
                              const statusInfo = primaryWorktreeStatus(wt, t);
                              const lockTip = lockReasonTooltip(wt, t);
                              const age = formatCompactAge(wt.lastActivityAt, nowMs);
                              const isRowBusy = busyKey === wt.selectionKey;
                              const secondaryLabel = wt.threadTitle
                                ? t("Thread: {title}", { title: wt.threadTitle })
                                : wt.isExternal
                                  ? t("External folder · {name}", {
                                      name: folderBasename(wt.worktreePath),
                                    })
                                  : shortenHomePath(wt.worktreePath);

                              return (
                                <div
                                  key={wt.selectionKey}
                                  className={cn(
                                    "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3rem_5.25rem] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35",
                                    checked && "bg-success/[0.04]",
                                  )}
                                >
                                  <div className="flex items-center justify-center">
                                    {isSafe ? (
                                      <SelectionCheckbox
                                        checked={checked}
                                        ariaLabel={t("Select {name}", {
                                          name: wt.branch ?? wt.worktreePath,
                                        })}
                                        onToggle={() => toggleSelection(wt.selectionKey)}
                                      />
                                    ) : (
                                      <SharedTooltipTrigger
                                        render={
                                          <span className="inline-flex cursor-help text-muted-foreground">
                                            <LockIcon className="size-3.5" aria-hidden />
                                          </span>
                                        }
                                        label={lockTip}
                                      />
                                    )}
                                  </div>

                                  <div className="flex min-w-0 flex-col gap-0.5">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                      <SharedTooltipTrigger
                                        render={
                                          <span className="truncate font-mono text-xs font-semibold text-foreground">
                                            {wt.branch ?? folderBasename(wt.worktreePath)}
                                          </span>
                                        }
                                        label={wt.worktreePath}
                                        variant="code"
                                      />
                                      <span
                                        className={cn(
                                          "inline-flex shrink-0 items-center gap-1 text-2xs font-medium",
                                          statusInfo.tone === "safe" && "text-success",
                                          statusInfo.tone === "active" && "text-info-foreground",
                                          statusInfo.tone === "warn" && "text-warning-foreground",
                                          statusInfo.tone === "muted" && "text-muted-foreground",
                                        )}
                                      >
                                        {statusInfo.tone === "safe" ? (
                                          <PullRequestGlyph.merged className="size-3" aria-hidden />
                                        ) : null}
                                        <span>{statusInfo.label}</span>
                                      </span>
                                    </div>
                                    <div className="flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
                                      <span className="truncate">{secondaryLabel}</span>
                                      {wt.listeningPorts.slice(0, 2).map((port) => (
                                        <SharedTooltipTrigger
                                          key={port}
                                          render={
                                            <button
                                              type="button"
                                              onClick={() => void handleStopWorktreePort(wt, port)}
                                              className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded bg-info/12 px-1.5 py-0.5 font-mono text-3xs font-medium tabular-nums text-info-foreground transition-colors hover:bg-info/20"
                                            >
                                              <ZapIcon className="size-2.5" aria-hidden />:{port}
                                            </button>
                                          }
                                          label={t("Click to stop :{port}", { port })}
                                        />
                                      ))}
                                    </div>
                                  </div>

                                  <span className="text-right font-mono text-xs tabular-nums text-foreground">
                                    {wt.bytes !== null ? formatBytes(wt.bytes) : "-"}
                                  </span>
                                  <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                                    {age}
                                  </span>
                                  <div className="flex items-center justify-end gap-0.5">
                                    <SharedTooltipTrigger
                                      render={
                                        <Button
                                          size="icon-xs"
                                          variant="ghost-muted"
                                          aria-label={t("Open folder")}
                                          onClick={() =>
                                            void openFolder(wt.environmentId, wt.worktreePath)
                                          }
                                        >
                                          <FolderIcon className="size-3.5" />
                                        </Button>
                                      }
                                      label={wt.worktreePath}
                                    />
                                    {wt.threadId !== null ? (
                                      <SharedTooltipTrigger
                                        render={
                                          <Button
                                            size="icon-xs"
                                            variant="ghost-muted"
                                            aria-label={t("Open thread")}
                                            onClick={() =>
                                              openThread(wt.environmentId, wt.threadId!)
                                            }
                                          >
                                            <ArrowUpRightIcon className="size-3.5" />
                                          </Button>
                                        }
                                        label={wt.threadTitle ?? t("Open thread")}
                                      />
                                    ) : null}
                                    {isSafe ? (
                                      <SharedTooltipTrigger
                                        render={
                                          <Button
                                            size="icon-xs"
                                            variant="ghost-destructive"
                                            aria-label={t("Remove worktree")}
                                            disabled={busyKey !== null}
                                            onClick={() => void handleDeleteWorktree(wt, false)}
                                          >
                                            {isRowBusy ? (
                                              <Spinner size="xs" />
                                            ) : (
                                              <Trash2Icon className="size-3.5" />
                                            )}
                                          </Button>
                                        }
                                        label={t("Remove worktree")}
                                      />
                                    ) : wt.canForceDelete ? (
                                      <SharedTooltipTrigger
                                        render={
                                          <Button
                                            size="icon-xs"
                                            variant="ghost-muted"
                                            aria-label={t("Force remove worktree")}
                                            disabled={busyKey !== null}
                                            onClick={() => setForceTarget(wt)}
                                          >
                                            <MoreHorizontalIcon className="size-3.5" />
                                          </Button>
                                        }
                                        label={t("Force remove (requires confirmation)")}
                                      />
                                    ) : (
                                      <SharedTooltipTrigger
                                        render={
                                          <Button
                                            size="icon-xs"
                                            variant="ghost-muted"
                                            disabled
                                            aria-label={lockTip}
                                          >
                                            <LockIcon className="size-3.5" />
                                          </Button>
                                        }
                                        label={lockTip}
                                      />
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                    {/* Orphan merged local branches */}
                    {searchedOrphanBranches.length > 0 && wtFilter !== "locked" ? (
                      <div>
                        <div className="flex items-center justify-between gap-2 border-y border-border/60 bg-muted/35 px-5 py-2 text-2xs">
                          <button
                            type="button"
                            onClick={() => setBranchesExpanded((open) => !open)}
                            className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-foreground"
                          >
                            {branchesExpanded ? (
                              <ChevronDownIcon
                                className="size-3.5 text-muted-foreground"
                                aria-hidden
                              />
                            ) : (
                              <ChevronRightIcon
                                className="size-3.5 text-muted-foreground"
                                aria-hidden
                              />
                            )}
                            <span>{t("Orphan local branches")}</span>
                            <span className="font-mono font-normal tabular-nums text-muted-foreground">
                              {searchedOrphanBranches.length}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setBranchesExpanded(true);
                              includeKeys(searchedOrphanBranches.map((br) => br.selectionKey));
                            }}
                            className="cursor-pointer font-medium text-info-foreground hover:underline"
                          >
                            {t("Select all merged")}
                          </button>
                        </div>
                        {branchesExpanded ? (
                          <div className="divide-y divide-border/50">
                            {searchedOrphanBranches.map((br) => {
                              const checked = isSelected(br.selectionKey);
                              const mergedText = mergeLabel(br.mergeKind, br.prNumber, t);
                              const age = formatCompactAge(br.lastCommitAt, nowMs);
                              const isRowBusy = busyKey === br.selectionKey;
                              return (
                                <div
                                  key={br.selectionKey}
                                  className={cn(
                                    "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3rem_5.25rem] items-center gap-3 px-5 py-2 transition-colors hover:bg-muted/35",
                                    checked && "bg-success/[0.04]",
                                  )}
                                >
                                  <SelectionCheckbox
                                    checked={checked}
                                    ariaLabel={t("Select {name}", { name: br.branch })}
                                    onToggle={() => toggleSelection(br.selectionKey)}
                                  />
                                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                    {effectiveProjectKey === null ? (
                                      <BoardProjectBadge
                                        projectLabel={br.projectName}
                                        visual={visualForProject(
                                          br.projectKey,
                                          br.environmentId,
                                          br.repositoryPath,
                                        )}
                                        size="xs"
                                        className="shrink-0 text-xs font-semibold"
                                      />
                                    ) : null}
                                    <span className="truncate font-mono text-xs font-medium text-foreground">
                                      {br.branch}
                                    </span>
                                    {mergedText ? (
                                      <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-success">
                                        <PullRequestGlyph.merged className="size-3" aria-hidden />
                                        <span>{mergedText}</span>
                                      </span>
                                    ) : null}
                                  </div>
                                  <span className="text-right text-2xs text-muted-foreground">
                                    {t("Local branch")}
                                  </span>
                                  <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                                    {age}
                                  </span>
                                  <div className="flex items-center justify-end">
                                    <SharedTooltipTrigger
                                      render={
                                        <Button
                                          size="icon-xs"
                                          variant="ghost-destructive"
                                          aria-label={t("Delete local branch")}
                                          disabled={busyKey !== null}
                                          onClick={() => void handleDeleteBranch(br)}
                                        >
                                          {isRowBusy ? (
                                            <Spinner size="xs" />
                                          ) : (
                                            <Trash2Icon className="size-3.5" />
                                          )}
                                        </Button>
                                      }
                                      label={t("Delete local branch")}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {worktreeGroups.length === 0 &&
                    (searchedOrphanBranches.length === 0 || wtFilter === "locked") ? (
                      <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-xs text-muted-foreground">
                        <CheckCircle2Icon className="size-4" aria-hidden />
                        <span>{t("No matching worktrees")}</span>
                      </div>
                    ) : null}
                  </div>
                )}
              </ScrollArea>

              <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border/75 bg-muted/30 px-5 py-2.5">
                <span className="text-xs text-muted-foreground">
                  {checkedWorktreesTabCount > 0 ? (
                    <>
                      <span>{t("{count} selected", { count: checkedWorktreesTabCount })}</span>
                      {checkedWorktreesTabBytes > 0 ? (
                        <>
                          {" · "}
                          <span className="font-mono font-medium tabular-nums text-success">
                            {t("Free {size}", { size: formatBytes(checkedWorktreesTabBytes) })}
                          </span>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <span>{t("Select merged worktrees or branches to clean")}</span>
                  )}
                </span>
                <Button
                  size="compact"
                  variant="default"
                  disabled={checkedWorktreesTabCount === 0 || busyKey !== null}
                  onClick={() =>
                    void executeCheckedCleanup({
                      worktrees: checkedWorktreesTabItems,
                      branches: checkedBranchesTabItems,
                      caches: [],
                      browsers: [],
                      busyTag: "clean-selected",
                    })
                  }
                >
                  {busyKey === "clean-selected" ? (
                    <Spinner size="xs" />
                  ) : (
                    <Trash2Icon className="size-3.5" aria-hidden />
                  )}
                  <span>{t("Clean selected ({count})", { count: checkedWorktreesTabCount })}</span>
                </Button>
              </footer>
            </>
          ) : null}

          {/* VIEW 3: Caches */}
          {tab === "caches" ? (
            <RuntimeCachesView
              caches={projectCaches}
              allCaches={view.caches}
              effectiveProjectKey={effectiveProjectKey}
              isLoading={view.isLoading}
              hasLoaded={view.hasLoaded}
              nowMs={nowMs}
              busyKey={busyKey}
              visualForProject={visualForProject}
              isCacheChecked={isCacheChecked}
              onToggleCache={toggleCacheSelection}
              onSelectSafeCaches={selectSafeCaches}
              onClearCacheSelection={clearCacheSelection}
              onClearProjectFilter={() => setSelectedProjectKey(null)}
              onOpenFolder={(environmentId, folderPath) =>
                void openFolder(environmentId, folderPath)
              }
              onCleanSingle={(cache) => requestCleanCaches([cache], cache.selectionKey)}
              onCleanSelected={(targets) => requestCleanCaches(targets, "clean-caches")}
            />
          ) : null}

          {/* VIEW 4: Running ports */}
          {tab === "ports" ? (
            <>
              <ScrollArea className="min-h-0 flex-1">
                {projectPorts.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-1.5 py-14 text-xs text-muted-foreground">
                    <PlugIcon className="size-4" aria-hidden />
                    <span>{t("No active local servers")}</span>
                  </div>
                ) : (
                  <div className="divide-y divide-border/50">
                    {projectPorts.map((entry) => {
                      const forward = findPortForward(forwards, entry.environmentId, entry.port);
                      const envRecord = allEnvironments.find(
                        (candidate) => candidate.environmentId === entry.environmentId,
                      );
                      const canForwardThis =
                        !entry.isLocalEnvironment &&
                        canForwardOnPrimary &&
                        envRecord !== undefined &&
                        canForwardPorts(envRecord);

                      return (
                        <RuntimePortRow
                          key={entry.key}
                          entry={entry}
                          showProjectName={effectiveProjectKey === null}
                          projectVisual={visualForProject(entry.projectKey, entry.environmentId)}
                          forwardLocalPort={forward?.localPort ?? null}
                          canForward={canForwardThis}
                          busyKey={busyKey}
                          onOpenPreview={(portEntry) => void handleOpenPortPreview(portEntry)}
                          onToggleForward={(portEntry, forwarded) =>
                            void handleToggleForward(portEntry, forwarded)
                          }
                          onOpenThread={openThread}
                          onStopPort={(portEntry) => void handleStopPort(portEntry)}
                        />
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
              <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border/75 bg-muted/30 px-5 py-2.5 text-2xs text-muted-foreground">
                <span>{t("{count} active local servers", { count: projectPorts.length })}</span>
              </footer>
            </>
          ) : null}

          {/* VIEW 4: Headless test browsers */}
          {tab === "browsers" ? (
            <>
              <ScrollArea className="min-h-0 flex-1">
                {view.headlessBrowsers.length === 0 ? (
                  view.isLoading && !view.hasLoaded ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
                      <Spinner size="sm" />
                      <span>{t("Scanning processes…")}</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-1.5 py-14 text-xs text-muted-foreground">
                      <CheckCircle2Icon className="size-4 text-success" aria-hidden />
                      <span>{t("No lingering headless browser processes")}</span>
                    </div>
                  )
                ) : (
                  <div className="divide-y divide-border/50">
                    {view.headlessBrowsers.map((browser) => {
                      const isOrphan = browser.status === "orphan";
                      const isActiveTest = browser.status === "active-test";
                      const isRowBusy = busyKey === browser.key;

                      return (
                        <div
                          key={browser.key}
                          className="grid grid-cols-[1.25rem_minmax(0,1fr)_5rem_3.25rem_2.5rem] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35"
                        >
                          <div className="flex items-center justify-center">
                            {isActiveTest ? (
                              <SharedTooltipTrigger
                                render={
                                  <span className="inline-flex cursor-help text-info-foreground">
                                    <LockIcon className="size-3.5" aria-hidden />
                                  </span>
                                }
                                label={t("Active test running, protected from cleanup")}
                              />
                            ) : (
                              <span
                                className={cn(
                                  "size-1.5 rounded-full",
                                  isOrphan ? "bg-warning" : "bg-muted-foreground/55",
                                )}
                                aria-hidden
                              />
                            )}
                          </div>

                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                              <SharedTooltipTrigger
                                render={
                                  <span className="truncate font-mono text-xs font-semibold text-foreground">
                                    {browser.name}
                                  </span>
                                }
                                label={t("PID {pid} · {command}", {
                                  pid: browser.pid,
                                  command: browser.command,
                                })}
                                variant="code"
                              />
                              <span
                                className={cn(
                                  "text-2xs font-medium",
                                  isOrphan
                                    ? "text-warning-foreground"
                                    : isActiveTest
                                      ? "text-info-foreground"
                                      : "text-muted-foreground",
                                )}
                              >
                                {isOrphan
                                  ? t("Orphan · test exited")
                                  : isActiveTest
                                    ? t("Active test running")
                                    : t("Idle")}
                              </span>
                            </div>
                            <p className="truncate text-2xs text-muted-foreground">
                              {engineLabel(browser.engine, t)}
                              {" · "}
                              {t("{count} proc", { count: browser.processCount })}
                              {browser.threadTitle ? ` · ${browser.threadTitle}` : ""}
                              {!browser.isLocalEnvironment ? ` · ${browser.environmentLabel}` : ""}
                            </p>
                          </div>

                          <span
                            className={cn(
                              "text-right font-mono text-xs tabular-nums",
                              isOrphan
                                ? "font-medium text-warning-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {formatBytes(browser.rssBytes)}
                          </span>
                          <span className="text-right font-mono text-2xs tabular-nums text-muted-foreground">
                            {formatCompactDuration(browser.uptimeSeconds)}
                          </span>
                          <div className="flex items-center justify-end">
                            {isActiveTest ? (
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-muted"
                                    disabled
                                    aria-label={t("Active test running")}
                                  >
                                    <LockIcon className="size-3.5" />
                                  </Button>
                                }
                                label={t("Active test running, protected from cleanup")}
                              />
                            ) : (
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    size="icon-xs"
                                    variant="ghost-destructive"
                                    aria-label={t("Stop headless browser")}
                                    disabled={busyKey !== null}
                                    onClick={() => void handleKillBrowser(browser)}
                                  >
                                    {isRowBusy ? (
                                      <Spinner size="xs" />
                                    ) : (
                                      <SquareIcon className="size-3 fill-current" />
                                    )}
                                  </Button>
                                }
                                label={t("Stop headless browser")}
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>

              <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border/75 bg-muted/30 px-5 py-2.5">
                <div className="flex flex-wrap items-center gap-3 text-2xs">
                  <span className="inline-flex items-center gap-1.5 text-success">
                    <ShieldCheckIcon className="size-3.5" aria-hidden />
                    <span>{t("User browsers excluded")}</span>
                  </span>
                  <span className="text-muted-foreground/45" aria-hidden>
                    ·
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-muted-foreground">
                    <Switch
                      checked={view.idleBrowserReclaimEnabled}
                      onCheckedChange={(checked) => void handleToggleIdleReclaim(Boolean(checked))}
                      aria-label={t("Auto-reclaim idle orphan browsers")}
                    />
                    <span>
                      {t("Auto-reclaim after {minutes}m", {
                        minutes: view.idleBrowserTimeoutMinutes,
                      })}
                    </span>
                  </label>
                </div>

                <Button
                  size="compact"
                  variant="destructive-outline"
                  disabled={view.overview.orphanBrowserCount === 0 || busyKey !== null}
                  onClick={() => void handleCleanOrphanBrowsers()}
                >
                  {busyKey === "clean-orphans" ? (
                    <Spinner size="xs" />
                  ) : (
                    <GhostIcon className="size-3.5" aria-hidden />
                  )}
                  <span>
                    {view.overview.orphanBrowserBytes > 0
                      ? t("Clean orphans · {size}", {
                          size: formatBytes(view.overview.orphanBrowserBytes),
                        })
                      : t("Clean orphans")}
                  </span>
                </Button>
              </footer>
            </>
          ) : null}
        </section>
      </div>

      {/* Secondary confirmation dialog for heavy build or global toolchain caches */}
      <Dialog
        open={cautionConfirmTargets !== null}
        onOpenChange={(open) => {
          if (!open && busyKey === null) setCautionConfirmTargets(null);
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Clean slow-to-rebuild caches?")}</DialogTitle>
            <DialogDescription>
              {cautionConfirmTargets
                ? t(
                    "Selected {count} cache entries ({size}), including compiled build outputs or global toolchain caches that will take longer to rebuild or re-download next time.",
                    {
                      count: cautionConfirmTargets.length,
                      size: formatBytes(
                        cautionConfirmTargets.reduce((sum, cache) => sum + cache.bytes, 0),
                      ),
                    },
                  )
                : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busyKey !== null}
              onClick={() => setCautionConfirmTargets(null)}
            >
              {t("Cancel")}
            </Button>
            <Button
              size="compact"
              variant="destructive"
              disabled={busyKey !== null || cautionConfirmTargets === null}
              onClick={() => {
                if (cautionConfirmTargets) {
                  void executeCleanCaches(cautionConfirmTargets, true, "clean-caches");
                }
              }}
            >
              {busyKey !== null ? <Spinner size="xs" /> : null}
              <span>{t("Clean caches")}</span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Secondary confirmation dialog for force-removing dirty / unpushed worktrees */}
      <Dialog
        open={forceTarget !== null}
        onOpenChange={(open) => {
          if (!open && busyKey === null) setForceTarget(null);
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("Force remove worktree?")}</DialogTitle>
            <DialogDescription>
              {forceTarget
                ? t(
                    "{branch} is protected ({reason}). Force removing permanently discards uncommitted local changes in this folder.",
                    {
                      branch: forceTarget.branch ?? forceTarget.worktreePath,
                      reason: lockReasonTooltip(forceTarget, t),
                    },
                  )
                : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busyKey !== null}
              onClick={() => setForceTarget(null)}
            >
              {t("Cancel")}
            </Button>
            <Button
              size="compact"
              variant="destructive"
              disabled={busyKey !== null || forceTarget === null}
              onClick={() => {
                if (forceTarget) void handleDeleteWorktree(forceTarget, true);
              }}
            >
              {busyKey !== null ? <Spinner size="xs" /> : null}
              <span>{t("Force remove")}</span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </AppRouteModal>
  );
}
