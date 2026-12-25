// fork: dedicated Caches view inside the Workspaces & Runtime manager.
import {
  formatCompactAge,
  groupWorkspaceCachesByProject,
  shortenHomePath,
  type ScopedRuntimeCache,
} from "@t3tools/client-runtime/fork/runtime/summary";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  LockIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { useT } from "../../hooks/useT";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { BoardProjectBadge, type BoardProjectVisual } from "../board/BoardProjectBadge";
import { cacheKindDescription, cacheKindLabel, cacheLockReasonLabel } from "./cacheLabels";

export type CacheFilter = "all" | "safe" | "workspace" | "runtime" | "toolchain";

function CacheCheckbox(props: {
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

function cacheFolderTarget(cache: ScopedRuntimeCache): string {
  if (cache.paths.length === 1) {
    const only = cache.paths[0]!;
    if (cache.kind === "tsbuildinfo" || cache.kind === "linter-cache") {
      return cache.workspacePath ?? only;
    }
    return only;
  }
  return cache.workspacePath ?? cache.displayPath;
}

function cachePathsTooltip(cache: ScopedRuntimeCache): string {
  const shown = cache.paths.slice(0, 6).map(shortenHomePath);
  if (cache.paths.length > 6) {
    shown.push(`… (+${cache.paths.length - 6})`);
  }
  return shown.join("\n");
}

function CacheRow(props: {
  readonly cache: ScopedRuntimeCache;
  readonly checked: boolean;
  readonly nowMs: number;
  readonly busyKey: string | null;
  readonly onToggle: (cache: ScopedRuntimeCache) => void;
  readonly onOpenFolder: (environmentId: EnvironmentId, folderPath: string) => void;
  readonly onCleanSingle: (cache: ScopedRuntimeCache) => void;
}) {
  const t = useT();
  const { cache } = props;
  const isSafe = cache.status === "safe";
  const isCaution = cache.status === "caution";
  const isProtected = cache.status === "protected";
  const isRowBusy = props.busyKey === cache.selectionKey;
  const label = cacheKindLabel(cache.kind, t);
  const desc = cacheKindDescription(cache.kind, t);
  const lockTip = cacheLockReasonLabel(cache.lockReason, t);
  const age = formatCompactAge(cache.lastModifiedAt, props.nowMs);
  const displayPath =
    cache.scope === "workspace" ? cache.displayPath : shortenHomePath(cache.displayPath);
  const openTarget = cacheFolderTarget(cache);

  return (
    <div
      className={cn(
        "grid grid-cols-[1.25rem_minmax(0,1fr)_4.75rem_3rem_3.75rem] items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/35",
        props.checked && isSafe && "bg-success/[0.04]",
        props.checked && isCaution && "bg-warning/[0.05]",
      )}
    >
      <div className="flex items-center justify-center">
        {isProtected ? (
          <SharedTooltipTrigger
            render={
              <span className="inline-flex cursor-help text-muted-foreground">
                <LockIcon className="size-3.5" aria-hidden />
              </span>
            }
            label={lockTip}
          />
        ) : (
          <CacheCheckbox
            checked={props.checked}
            ariaLabel={t("Select {name}", { name: label })}
            onToggle={() => props.onToggle(cache)}
          />
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <SharedTooltipTrigger
            render={<span className="truncate text-xs font-semibold text-foreground">{label}</span>}
            label={cachePathsTooltip(cache)}
            variant="code"
          />
          {isSafe ? (
            <span className="shrink-0 text-2xs font-medium text-success">{t("Safe to clean")}</span>
          ) : isCaution ? (
            <span className="shrink-0 text-2xs font-medium text-warning-foreground">
              {t("Slow rebuild")}
            </span>
          ) : (
            <span className="shrink-0 text-2xs font-medium text-muted-foreground">
              {t("In use")}
            </span>
          )}
          {!cache.isLocalEnvironment ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
              <ServerIcon className="size-3" aria-hidden />
              <span>{cache.environmentLabel}</span>
            </span>
          ) : null}
        </div>
        <p className="truncate text-2xs text-muted-foreground">
          <span className="font-mono">{displayPath}</span>
          {cache.itemCount > 1 ? ` · ${t("{count} items", { count: cache.itemCount })}` : ""}
          {desc ? ` · ${desc}` : ""}
        </p>
      </div>

      <span
        className={cn(
          "text-right font-mono text-xs tabular-nums",
          isSafe
            ? "font-medium text-foreground"
            : isCaution
              ? "font-medium text-warning-foreground"
              : "text-muted-foreground",
        )}
      >
        {formatBytes(cache.bytes)}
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
              onClick={() => props.onOpenFolder(cache.environmentId, openTarget)}
            >
              <FolderIcon className="size-3.5" />
            </Button>
          }
          label={shortenHomePath(openTarget)}
        />
        {isProtected ? (
          <SharedTooltipTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" disabled aria-label={lockTip}>
                <LockIcon className="size-3.5" />
              </Button>
            }
            label={lockTip}
          />
        ) : (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-destructive"
                aria-label={t("Clean cache")}
                disabled={props.busyKey !== null}
                onClick={() => props.onCleanSingle(cache)}
              >
                {isRowBusy ? <Spinner size="xs" /> : <Trash2Icon className="size-3.5" />}
              </Button>
            }
            label={isCaution ? t("Clean cache (requires confirmation)") : t("Clean cache")}
          />
        )}
      </div>
    </div>
  );
}

export function RuntimeCachesView(props: {
  readonly caches: readonly ScopedRuntimeCache[];
  readonly allCaches: readonly ScopedRuntimeCache[];
  readonly effectiveProjectKey: string | null;
  readonly isLoading: boolean;
  readonly hasLoaded: boolean;
  readonly nowMs: number;
  readonly busyKey: string | null;
  readonly visualForProject: (
    projectKey: string,
    environmentId: EnvironmentId,
    repositoryPath?: string | null,
  ) => BoardProjectVisual | null;
  readonly isCacheChecked: (cache: ScopedRuntimeCache) => boolean;
  readonly onToggleCache: (cache: ScopedRuntimeCache) => void;
  readonly onSelectSafeCaches: (caches: readonly ScopedRuntimeCache[]) => void;
  readonly onClearCacheSelection: (caches: readonly ScopedRuntimeCache[]) => void;
  readonly onClearProjectFilter: () => void;
  readonly onOpenFolder: (environmentId: EnvironmentId, folderPath: string) => void;
  readonly onCleanSingle: (cache: ScopedRuntimeCache) => void;
  readonly onCleanSelected: (caches: readonly ScopedRuntimeCache[]) => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<CacheFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(() => new Set());

  const isSectionExpanded = (sectionId: string) => !collapsedSections.has(sectionId);
  const toggleSection = (sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const searchedCaches =
    normalizedSearch.length === 0
      ? props.caches
      : props.caches.filter((cache) =>
          `${cache.projectName ?? ""} ${cacheKindLabel(cache.kind, t)} ${cache.kind} ${cache.displayPath}`
            .toLowerCase()
            .includes(normalizedSearch),
        );

  const filteredCaches = searchedCaches.filter((cache) => {
    if (filter === "safe") return cache.status === "safe";
    if (filter === "workspace") return cache.scope === "workspace";
    if (filter === "runtime") return cache.scope === "t3-runtime";
    if (filter === "toolchain") return cache.scope === "toolchain";
    return true;
  });

  const workspaceGroups = groupWorkspaceCachesByProject(filteredCaches);
  const t3RuntimeCaches = filteredCaches.filter((cache) => cache.scope === "t3-runtime");
  const toolchainCaches = filteredCaches.filter((cache) => cache.scope === "toolchain");

  const globalRuntimeCaches = props.allCaches.filter((cache) => cache.scope !== "workspace");
  const globalRuntimeBytes = globalRuntimeCaches.reduce((sum, cache) => sum + cache.bytes, 0);

  const selectableVisible = filteredCaches.filter((cache) => cache.status !== "protected");
  const safeVisible = filteredCaches.filter((cache) => cache.status === "safe");
  const checkedCaches = selectableVisible.filter((cache) => props.isCacheChecked(cache));
  const checkedBytes = checkedCaches.reduce((sum, cache) => sum + cache.bytes, 0);
  const allSafeChecked =
    safeVisible.length > 0 && safeVisible.every((cache) => props.isCacheChecked(cache));

  const safeCount = searchedCaches.filter((cache) => cache.status === "safe").length;
  const workspaceCount = searchedCaches.filter((cache) => cache.scope === "workspace").length;
  const runtimeCount = searchedCaches.filter((cache) => cache.scope === "t3-runtime").length;
  const toolchainCount = searchedCaches.filter((cache) => cache.scope === "toolchain").length;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-muted/25 px-5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="w-52 max-w-full">
            <Input
              size="sm"
              value={searchQuery}
              placeholder={t("Search caches, projects, paths…")}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          <div className="inline-flex items-center gap-3 text-xs">
            <button
              type="button"
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
              className={cn(
                "cursor-pointer border-b-2 py-1 font-medium transition-colors",
                filter === "all"
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t("All")}{" "}
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {searchedCaches.length}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={filter === "safe"}
              onClick={() => setFilter("safe")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 border-b-2 py-1 font-medium transition-colors",
                filter === "safe"
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="size-1.5 rounded-full bg-success" aria-hidden />
              <span>{t("Safe")}</span>
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {safeCount}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={filter === "workspace"}
              onClick={() => setFilter("workspace")}
              className={cn(
                "cursor-pointer border-b-2 py-1 font-medium transition-colors",
                filter === "workspace"
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t("Workspace")}{" "}
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {workspaceCount}
              </span>
            </button>
            {props.effectiveProjectKey === null ? (
              <>
                <button
                  type="button"
                  aria-pressed={filter === "runtime"}
                  onClick={() => setFilter("runtime")}
                  className={cn(
                    "cursor-pointer border-b-2 py-1 font-medium transition-colors",
                    filter === "runtime"
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("Runtime")}{" "}
                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {runtimeCount}
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={filter === "toolchain"}
                  onClick={() => setFilter("toolchain")}
                  className={cn(
                    "cursor-pointer border-b-2 py-1 font-medium transition-colors",
                    filter === "toolchain"
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("Toolchain")}{" "}
                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {toolchainCount}
                  </span>
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {props.isLoading && !props.hasLoaded ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <span>{t("Scanning caches…")}</span>
          </div>
        ) : (
          <div>
            {/* Workspace caches grouped by project */}
            {workspaceGroups.map((group) => {
              const groupSafeItems = group.items.filter((cache) => cache.status === "safe");
              const sectionKey = `project:${group.key}`;
              const expanded = props.effectiveProjectKey !== null || isSectionExpanded(sectionKey);
              return (
                <div key={group.key}>
                  {props.effectiveProjectKey === null ? (
                    <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/40 px-5 py-2.5">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleSection(sectionKey)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                      >
                        {expanded ? (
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
                        <BoardProjectBadge
                          projectLabel={group.projectName}
                          visual={props.visualForProject(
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
                      </button>
                      <div className="flex shrink-0 items-center gap-3 text-2xs">
                        <span className="font-mono tabular-nums text-muted-foreground">
                          {formatBytes(group.totalBytes)}
                        </span>
                        {groupSafeItems.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => props.onSelectSafeCaches(groupSafeItems)}
                            className="cursor-pointer font-medium text-info-foreground hover:underline"
                          >
                            {t("Select safe ({count})", { count: groupSafeItems.length })}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {expanded ? (
                    <div className="divide-y divide-border/50">
                      {group.items.map((cache) => (
                        <CacheRow
                          key={cache.selectionKey}
                          cache={cache}
                          checked={props.isCacheChecked(cache)}
                          nowMs={props.nowMs}
                          busyKey={props.busyKey}
                          onToggle={props.onToggleCache}
                          onOpenFolder={props.onOpenFolder}
                          onCleanSingle={props.onCleanSingle}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {/* T3 Extend runtime caches */}
            {t3RuntimeCaches.length > 0 ? (
              <div>
                <div className="flex items-center justify-between gap-3 border-y border-border/60 bg-muted/40 px-5 py-2.5 text-2xs">
                  <button
                    type="button"
                    aria-expanded={isSectionExpanded("t3-runtime")}
                    onClick={() => toggleSection("t3-runtime")}
                    className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-semibold text-foreground"
                  >
                    {isSectionExpanded("t3-runtime") ? (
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
                    <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="truncate">
                      {t("Runtime environment caches ({count})", { count: t3RuntimeCaches.length })}
                    </span>
                    <span className="shrink-0 font-mono font-normal tabular-nums text-muted-foreground">
                      {formatBytes(t3RuntimeCaches.reduce((sum, cache) => sum + cache.bytes, 0))}
                    </span>
                  </button>
                  <span className="shrink-0 text-muted-foreground">
                    {t("Databases and credentials are never touched")}
                  </span>
                </div>
                {isSectionExpanded("t3-runtime") ? (
                  <div className="divide-y divide-border/50">
                    {t3RuntimeCaches.map((cache) => (
                      <CacheRow
                        key={cache.selectionKey}
                        cache={cache}
                        checked={props.isCacheChecked(cache)}
                        nowMs={props.nowMs}
                        busyKey={props.busyKey}
                        onToggle={props.onToggleCache}
                        onOpenFolder={props.onOpenFolder}
                        onCleanSingle={props.onCleanSingle}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Developer toolchain caches (opt-in) */}
            {toolchainCaches.length > 0 ? (
              <div>
                <div className="flex items-center justify-between gap-3 border-y border-border/60 bg-muted/40 px-5 py-2.5 text-2xs">
                  <button
                    type="button"
                    aria-expanded={isSectionExpanded("toolchain")}
                    onClick={() => toggleSection("toolchain")}
                    className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left font-semibold text-foreground"
                  >
                    {isSectionExpanded("toolchain") ? (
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
                    <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                    <span className="truncate">
                      {t("Developer toolchain caches ({count})", { count: toolchainCaches.length })}
                    </span>
                    <span className="shrink-0 font-mono font-normal tabular-nums text-muted-foreground">
                      {formatBytes(toolchainCaches.reduce((sum, cache) => sum + cache.bytes, 0))}
                    </span>
                  </button>
                  <span className="shrink-0 text-muted-foreground">
                    {t("Opt-in · slower to rebuild or re-download")}
                  </span>
                </div>
                {isSectionExpanded("toolchain") ? (
                  <div className="divide-y divide-border/50">
                    {toolchainCaches.map((cache) => (
                      <CacheRow
                        key={cache.selectionKey}
                        cache={cache}
                        checked={props.isCacheChecked(cache)}
                        nowMs={props.nowMs}
                        busyKey={props.busyKey}
                        onToggle={props.onToggleCache}
                        onOpenFolder={props.onOpenFolder}
                        onCleanSingle={props.onCleanSingle}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Notice for machine-wide runtime caches when scoped to one project */}
            {props.effectiveProjectKey !== null && globalRuntimeCaches.length > 0 ? (
              <div className="flex items-center justify-between gap-2 border-t border-border/55 bg-muted/20 px-5 py-2.5 text-2xs text-muted-foreground">
                <span>
                  {t("{count} runtime & toolchain caches ({size}) exist across this machine", {
                    count: globalRuntimeCaches.length,
                    size: formatBytes(globalRuntimeBytes),
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    props.onClearProjectFilter();
                    setFilter(
                      props.allCaches.some((cache) => cache.scope === "t3-runtime")
                        ? "runtime"
                        : "toolchain",
                    );
                  }}
                  className="cursor-pointer font-medium text-info-foreground hover:underline"
                >
                  {t("View runtime caches")} ›
                </button>
              </div>
            ) : null}

            {workspaceGroups.length === 0 &&
            t3RuntimeCaches.length === 0 &&
            toolchainCaches.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 py-14 text-xs text-muted-foreground">
                <CheckCircle2Icon className="size-4 text-success" aria-hidden />
                <span>{t("No cleanable caches found")}</span>
              </div>
            ) : null}
          </div>
        )}
      </ScrollArea>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border/75 bg-muted/30 px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {checkedCaches.length > 0 ? (
            <>
              <span>{t("{count} selected", { count: checkedCaches.length })}</span>
              {checkedBytes > 0 ? (
                <>
                  {" · "}
                  <span className="font-mono font-medium tabular-nums text-success">
                    {t("Free {size}", { size: formatBytes(checkedBytes) })}
                  </span>
                </>
              ) : null}
            </>
          ) : (
            <span>{t("Select caches to clean")}</span>
          )}
          {safeVisible.length > 0 ? (
            <>
              <span className="text-muted-foreground/45" aria-hidden>
                ·
              </span>
              <button
                type="button"
                onClick={() =>
                  allSafeChecked
                    ? props.onClearCacheSelection(selectableVisible)
                    : props.onSelectSafeCaches(safeVisible)
                }
                className="cursor-pointer text-2xs font-medium text-info-foreground hover:underline"
              >
                {allSafeChecked
                  ? t("Deselect all")
                  : t("Select safe ({count})", { count: safeVisible.length })}
              </button>
            </>
          ) : null}
        </div>
        <Button
          size="compact"
          variant="default"
          disabled={checkedCaches.length === 0 || props.busyKey !== null}
          onClick={() => props.onCleanSelected(checkedCaches)}
        >
          {props.busyKey === "clean-caches" ? (
            <Spinner size="xs" />
          ) : (
            <Trash2Icon className="size-3.5" aria-hidden />
          )}
          <span>{t("Clean selected ({count})", { count: checkedCaches.length })}</span>
        </Button>
      </footer>
    </>
  );
}
