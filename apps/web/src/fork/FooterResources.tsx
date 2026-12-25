import { useAtomValue } from "@effect/atom-react";
import {
  formatGaugePercent,
  summarizeHostResourcesOverview,
  type HostDiskViewEntry,
  type HostMetricSeverity,
  type HostResourcesOverview,
  type HostUptimeParts,
} from "@t3tools/client-runtime/fork/hostResources/summary";
import {
  AuthDiagnosticsReadScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type HostPressure,
} from "@t3tools/contracts";
import { FORK } from "@t3tools/shared/forkIdentity";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CpuIcon,
  HardDriveIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { PopoverClose } from "../components/ui/popover";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useNowMinute } from "../hooks/useNowMinute";
import { useT } from "../hooks/useT";
import { formatBytes } from "../lib/formatBytes";
import { cn } from "../lib/utils";
import { environmentHostPressureAtom } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { FOOTER_TONE_CLASS, FooterChip } from "./FooterChip";
import { type FooterChipSize, type FooterDensity, footerChipSize } from "./footerDensity.logic";
import { FooterEnvironmentSwitcher } from "./FooterEnvironmentSwitcher";
import type { FooterLimitEnvironment } from "./footerLimits.logic";
import {
  type FooterResourceRow,
  type FooterResourceSummary,
  footerHostResourcesLabels,
  formatCpuPercent,
  summarizeResources,
} from "./footerResources.logic";
import { HostResourceTrendChart } from "./HostResourceTrendChart";
import { ResourceArcGauge } from "./ResourceArcGauge";
import { useEnvironmentRuntimeSnapshot } from "./runtime/runtimeStore";
import { useHeldValue } from "./useHeldValue";
import { useWindowVisible } from "./useWindowVisible";

const POPOVER_CARD_CLASS =
  "rounded-xl border border-border bg-popover text-popover-foreground shadow-xl";

const EMPTY_ENVIRONMENTS: readonly FooterLimitEnvironment[] = [];

export interface FooterResourcesData {
  readonly host: HostResourcesOverview | null;
  readonly pressure: HostPressure | undefined;
  readonly processes: FooterResourceSummary | null;
  readonly tone: HostMetricSeverity;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

/**
 * Host CPU, memory, disk free space, network, load, uptime, trend history, and T3 process totals
 * for one environment. Rides slow 60s / background streams while the panel is closed, drops all
 * subscriptions when the window is hidden, and switches to the 15s / live streams while open.
 */
export function useFooterResources(
  environmentId: EnvironmentId | null,
  panelOpen: boolean,
): FooterResourcesData | null {
  const visible = useWindowVisible();
  const canReadHost = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canReadDiagnostics = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const hostEnvironmentId = environmentId !== null && canReadHost ? environmentId : null;
  const diagEnvironmentId = environmentId !== null && canReadDiagnostics ? environmentId : null;
  const hostSubscribed = hostEnvironmentId !== null && visible;
  const diagSubscribed = diagEnvironmentId !== null && visible;

  const backgroundHost = useEnvironmentQuery(
    hostSubscribed && !panelOpen
      ? serverEnvironment.backgroundHostResources({ environmentId: hostEnvironmentId, input: {} })
      : null,
  );
  const liveHost = useEnvironmentQuery(
    hostSubscribed && panelOpen
      ? serverEnvironment.liveHostResources({ environmentId: hostEnvironmentId, input: {} })
      : null,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    hostEnvironmentId === null ? undefined : pressures.get(hostEnvironmentId),
  );

  const backgroundDiag = useEnvironmentQuery(
    diagSubscribed && !panelOpen
      ? serverEnvironment.resourceTelemetry({
          environmentId: diagEnvironmentId,
          input: { cadence: "background" },
        })
      : null,
  );
  const liveDiag = useEnvironmentQuery(
    diagSubscribed && panelOpen
      ? serverEnvironment.resourceTelemetry({ environmentId: diagEnvironmentId, input: {} })
      : null,
  );

  const rawHost = liveHost.data ?? backgroundHost.data;
  const heldHost = useHeldValue(hostEnvironmentId, rawHost);
  const rawDiag = liveDiag.data ?? backgroundDiag.data;
  const heldProcesses = useHeldValue(
    diagEnvironmentId,
    rawDiag === null ? null : summarizeResources(rawDiag),
  );

  if (hostEnvironmentId === null && diagEnvironmentId === null) return null;
  const host = heldHost === null ? null : summarizeHostResourcesOverview(heldHost, pressure);
  if (host === null && heldProcesses === null) return null;

  // Streaming `resourceTelemetry` stays `waiting` for the lifetime of the subscription, so only
  // the request-response host query drives the refresh button's busy state.
  const isPending = panelOpen ? liveHost.isPending : backgroundHost.isPending;

  const refresh = () => {
    if (hostEnvironmentId !== null) {
      if (panelOpen) liveHost.refresh();
      else backgroundHost.refresh();
    }
    if (diagEnvironmentId !== null) {
      if (panelOpen) liveDiag.refresh();
      else backgroundDiag.refresh();
    }
  };

  return {
    host,
    pressure,
    processes: heldProcesses,
    tone: host?.worstTone ?? "ok",
    isPending,
    refresh,
  };
}

export function footerResourcesSize(
  data: Pick<FooterResourcesData, "host" | "processes">,
  formatDiskFree?: (free: string) => string,
): FooterChipSize {
  return footerChipSize(footerHostResourcesLabels(data.host, data.processes, formatDiskFree));
}

function formatRate(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) {
    return "-";
  }
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** Avoids repeating the unit when both values share it (e.g. `15.1/24.0 GB`). */
function formatBytePair(usedBytes: number, totalBytes: number): string {
  const used = formatBytes(usedBytes);
  const total = formatBytes(totalBytes);
  const usedParts = used.split(" ");
  const totalParts = total.split(" ");
  if (usedParts.length === 2 && totalParts.length === 2 && usedParts[1] === totalParts[1]) {
    return `${usedParts[0]}/${totalParts[0]} ${totalParts[1]}`;
  }
  return `${used}/${total}`;
}

function formatUptime(uptime: HostUptimeParts | null, t: ReturnType<typeof useT>): string {
  if (uptime === null) return "-";
  if (uptime.kind === "daysHours") {
    return t("{days}d {hours}h", { days: uptime.days, hours: uptime.hours });
  }
  if (uptime.kind === "hoursMinutes") {
    return t("{hours}h {minutes}m", { hours: uptime.hours, minutes: uptime.minutes });
  }
  if (uptime.minutes < 1) return t("<1m");
  return t("{minutes}m", { minutes: uptime.minutes });
}

function diskBarColor(usedPercent: number): string {
  if (usedPercent >= 92) return "var(--destructive)";
  if (usedPercent >= 80) return "var(--warning)";
  return "var(--primary)";
}

function ResourceRowView(props: { readonly row: FooterResourceRow }) {
  const { row } = props;
  const t = useT();
  const name =
    row.kind === "agent"
      ? (row.label ?? "")
      : row.kind === "terminal"
        ? t("Terminal")
        : row.kind === "t3"
          ? FORK.appBaseName
          : t("Other");
  return (
    <div className="flex items-baseline justify-between gap-2 text-2xs text-muted-foreground">
      <span className="truncate text-foreground/85">{name}</span>
      <span className="shrink-0 tabular-nums">
        {row.processCount === 1
          ? t("{count} process", { count: row.processCount })
          : t("{count} processes", { count: row.processCount })}
        {" · "}
        {formatCpuPercent(row.cpuPercent)}
        {" · "}
        {formatBytes(row.rssBytes)}
      </span>
    </div>
  );
}

function DiskVolumeRow({ disk }: { readonly disk: HostDiskViewEntry }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2 text-2xs">
        <span className="flex min-w-0 items-center gap-1.5">
          <HardDriveIcon className="size-3 shrink-0 text-muted-foreground/75" aria-hidden />
          <span className="truncate font-medium text-foreground">{disk.displayName}</span>
          {disk.isT3Storage ? (
            <span className="shrink-0 rounded bg-muted px-1 py-px text-3xs font-medium text-muted-foreground">
              T3
            </span>
          ) : null}
        </span>
        <span className="shrink-0 text-2xs tabular-nums">
          <span className="font-medium text-foreground">
            {t("{free} free", { free: formatBytes(disk.freeBytes) })}
          </span>
          <span className="text-muted-foreground">
            {" · "}
            {formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)}
          </span>
        </span>
      </div>
      <div
        aria-hidden
        className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/10"
      >
        {disk.usedPercent > 0 ? (
          <div
            className="absolute inset-y-0 left-0 min-w-1 rounded-full"
            style={{
              width: `${Math.min(100, disk.usedPercent)}%`,
              backgroundColor: diskBarColor(disk.usedPercent),
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function DiskGaugeTooltip({
  host,
  pressure,
}: {
  readonly host: HostResourcesOverview;
  readonly pressure: HostPressure | undefined;
}) {
  const t = useT();
  const disk = host.disk;
  if (disk === null) {
    return <span className="text-2xs text-muted-foreground">{t("Disk space unavailable")}</span>;
  }
  const hasMultipleDisks = disk.disks.length > 1;
  return (
    <div className="flex flex-col gap-1 text-2xs">
      {pressure?.disk === "severe" ? (
        <span className="font-medium text-destructive-foreground">
          {t("Almost out of disk space")}
        </span>
      ) : pressure?.disk === "elevated" ? (
        <span className="font-medium text-warning-foreground">
          {t("Running low on disk space")}
        </span>
      ) : null}
      <div className="flex flex-col gap-0.5 tabular-nums">
        <span className="font-medium text-foreground">
          {t("{free} free of {total}", {
            free: formatBytes(disk.primary.freeBytes),
            total: formatBytes(disk.primary.totalBytes),
          })}
        </span>
        <span className="text-muted-foreground">
          {t("{used} used ({percent})", {
            used: formatBytes(disk.primary.usedBytes),
            percent: formatGaugePercent(disk.primary.usedPercent),
          })}
        </span>
      </div>
      {hasMultipleDisks ? (
        <div className="flex flex-col gap-0.5 border-t border-border/50 pt-1 tabular-nums">
          {disk.disks.map((entry) => (
            <div key={entry.mount} className="flex items-baseline justify-between gap-3">
              <span className="truncate text-foreground">
                {entry.displayName}
                {entry.isT3Storage ? " (T3)" : ""}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {t("{free} free", { free: formatBytes(entry.freeBytes) })} ·{" "}
                {formatGaugePercent(entry.usedPercent)}
              </span>
            </div>
          ))}
          <span className="pt-0.5 text-3xs text-muted-foreground/80">
            {t("Click to toggle all disks")}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function ResourcesPanel(props: {
  readonly scopeEnvironmentId: EnvironmentId | null;
  readonly environments: readonly FooterLimitEnvironment[];
  readonly scopeData: FooterResourcesData;
  readonly machineLabel: string | null;
  readonly pickedEnvironmentId: EnvironmentId | null;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const {
    scopeEnvironmentId,
    environments,
    scopeData,
    machineLabel,
    pickedEnvironmentId,
    onSelectEnvironment,
  } = props;
  const t = useT();
  const m = useMessages();
  const navigate = useNavigate();
  const now = Date.parse(`${useNowMinute()}Z`);
  const [disksExpanded, setDisksExpanded] = useState(false);
  const [processesExpanded, setProcessesExpanded] = useState(false);

  const activeEnvironmentId =
    pickedEnvironmentId !== null &&
    environments.some((env) => env.environmentId === pickedEnvironmentId)
      ? pickedEnvironmentId
      : scopeEnvironmentId;
  const switchedEnvironment =
    activeEnvironmentId !== null && activeEnvironmentId !== scopeEnvironmentId;
  const switchedData = useFooterResources(switchedEnvironment ? activeEnvironmentId : null, true);
  const activeData = switchedEnvironment ? switchedData : scopeData;

  const host = activeData?.host ?? null;
  const pressure = activeData?.pressure;
  const processes = activeData?.processes ?? null;
  const isRefreshing = activeData?.isPending ?? switchedEnvironment;

  const updatedLabel =
    host !== null
      ? formatRelativeTimeLabel(DateTime.formatIso(DateTime.makeUnsafe(host.sampledAt)), now, m)
      : null;

  const disk = host?.disk ?? null;
  const hasMultipleDisks = disk !== null && disk.disks.length > 1;
  const totalProcessCount = processes?.rows.reduce((sum, row) => sum + row.processCount, 0) ?? 0;
  const runtimeSnapshot = useEnvironmentRuntimeSnapshot(activeEnvironmentId, true);
  const safeWorktrees = runtimeSnapshot?.worktrees.filter((wt) => wt.status === "safe") ?? [];
  const safeCaches = runtimeSnapshot?.caches?.filter((cache) => cache.status === "safe") ?? [];
  const reclaimableWorktreeBytes = safeWorktrees.reduce((sum, wt) => sum + (wt.bytes ?? 0), 0);
  const reclaimableCacheBytes = safeCaches.reduce((sum, cache) => sum + cache.bytes, 0);
  const totalReclaimableBytes = reclaimableWorktreeBytes + reclaimableCacheBytes;
  const hasQuickReclaimable = safeWorktrees.length > 0 || safeCaches.length > 0;

  return (
    <div className={cn("flex w-68 max-w-[calc(100vw-2rem)] shrink-0 flex-col", POPOVER_CARD_CLASS)}>
      {/* Header matching FooterUsageLimits */}
      <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border/50 px-2 py-1">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span className="shrink-0 font-semibold text-foreground text-xs">
            {t("Resource usage")}
          </span>
          <FooterEnvironmentSwitcher
            environments={environments}
            activeEnvironmentId={activeEnvironmentId}
            scopeEnvironmentId={scopeEnvironmentId}
            fallbackLabel={machineLabel}
            onSelectEnvironment={(environmentId) => {
              onSelectEnvironment(environmentId);
              setDisksExpanded(false);
            }}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {updatedLabel !== null ? (
            <span className="text-3xs text-muted-foreground tabular-nums">
              {t("Updated {time}", { time: updatedLabel })}
            </span>
          ) : null}
          {activeEnvironmentId !== null && activeData !== null ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("Refresh resources")}
              aria-busy={isRefreshing}
              disabled={isRefreshing}
              onClick={activeData.refresh}
            >
              <RefreshIcon size="xs" refreshing={isRefreshing} />
            </Button>
          ) : null}
        </div>
      </div>

      {/* Main dashboard body */}
      {host !== null ? (
        <div className="flex flex-col">
          {/* Top 3 arc gauges: CPU, Memory, Disk (with prominent free space) */}
          <div className="grid grid-cols-3 gap-0.5 px-1.5 py-1">
            <SharedTooltipTrigger
              render={
                <div className="min-w-0">
                  <ResourceArcGauge
                    percent={host.cpuPercent}
                    label={t("CPU")}
                    tone={host.cpuTone}
                    primaryCaption={t("{count} cores", { count: host.cpuCount })}
                  />
                </div>
              }
              label={
                <div className="flex flex-col gap-0.5 text-2xs tabular-nums">
                  <span className="font-medium text-foreground">
                    {t("CPU")} · {formatGaugePercent(host.cpuPercent)}
                  </span>
                  <span className="text-muted-foreground">
                    {t("{count} cores", { count: host.cpuCount })}
                  </span>
                  {pressure?.cpu === "severe" || pressure?.cpu === "elevated" ? (
                    <span className={FOOTER_TONE_CLASS[host.cpuTone]}>
                      {t("Some tasks are waiting for a free CPU.")}
                    </span>
                  ) : null}
                </div>
              }
            />

            <SharedTooltipTrigger
              render={
                <div className="min-w-0">
                  <ResourceArcGauge
                    percent={host.memoryPercent}
                    label={t("Memory")}
                    tone={host.memoryTone}
                    primaryCaption={formatBytePair(host.memoryUsedBytes, host.memoryTotalBytes)}
                    secondaryCaption={t("{available} available", {
                      available: formatBytes(host.memoryAvailableBytes),
                    })}
                  />
                </div>
              }
              label={
                <div className="flex flex-col gap-0.5 text-2xs tabular-nums">
                  <span className="font-medium text-foreground">
                    {t("Memory")} · {formatGaugePercent(host.memoryPercent)}
                  </span>
                  <span className="text-muted-foreground">
                    {formatBytes(host.memoryUsedBytes)} / {formatBytes(host.memoryTotalBytes)}
                  </span>
                  <span className="text-muted-foreground">
                    {t("{available} available", {
                      available: formatBytes(host.memoryAvailableBytes),
                    })}
                  </span>
                </div>
              }
            />

            <SharedTooltipTrigger
              render={
                <div className="min-w-0">
                  <ResourceArcGauge
                    percent={disk?.primary.usedPercent ?? null}
                    label={t("Disk")}
                    tone={host.diskTone}
                    primaryCaption={
                      disk !== null
                        ? t("{free} free", { free: formatBytes(disk.primary.freeBytes) })
                        : "-"
                    }
                    primaryCaptionClassName={cn(
                      "font-medium",
                      host.diskTone === "ok" ? "text-foreground" : FOOTER_TONE_CLASS[host.diskTone],
                    )}
                    secondaryCaption={
                      disk !== null
                        ? hasMultipleDisks
                          ? `${formatBytePair(disk.primary.usedBytes, disk.primary.totalBytes)} · ${t("{count} disks", { count: disk.disks.length })}`
                          : formatBytePair(disk.primary.usedBytes, disk.primary.totalBytes)
                        : undefined
                    }
                    {...(hasMultipleDisks
                      ? {
                          onClick: () => setDisksExpanded((open) => !open),
                          ariaLabel: t("Toggle disk list"),
                          ariaExpanded: disksExpanded,
                        }
                      : {})}
                  />
                </div>
              }
              label={<DiskGaugeTooltip host={host} pressure={pressure} />}
            />
          </div>

          {/* Expandable multi-disk breakdown */}
          {hasMultipleDisks && disksExpanded ? (
            <div className="flex flex-col gap-1.5 border-t border-border/50 bg-muted/15 px-2.5 py-1.5">
              {disk.disks.map((entry) => (
                <DiskVolumeRow key={entry.mount} disk={entry} />
              ))}
            </div>
          ) : null}

          {/* Middle 4-column system telemetry strip: Download, Upload, Load 1/5/15, Uptime */}
          {host.hasSystemStats ? (
            <div className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,1.45fr)_minmax(0,0.85fr)] gap-x-1 border-t border-border/50 px-2 py-1">
              <div className="flex min-w-0 flex-col">
                <span className="inline-flex items-center gap-0.5 text-3xs leading-tight text-muted-foreground">
                  <ArrowDownIcon className="size-2.5 shrink-0" aria-hidden />
                  <span className="truncate">{t("Download")}</span>
                </span>
                <span className="truncate text-3xs font-medium leading-tight text-foreground tabular-nums">
                  {formatRate(host.networkRxBytesPerSecond)}
                </span>
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="inline-flex items-center gap-0.5 text-3xs leading-tight text-muted-foreground">
                  <ArrowUpIcon className="size-2.5 shrink-0" aria-hidden />
                  <span className="truncate">{t("Upload")}</span>
                </span>
                <span className="truncate text-3xs font-medium leading-tight text-foreground tabular-nums">
                  {formatRate(host.networkTxBytesPerSecond)}
                </span>
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-3xs leading-tight text-muted-foreground">
                  {t("Load 1/5/15")}
                </span>
                <span className="truncate text-3xs font-medium leading-tight text-foreground tabular-nums">
                  {host.loadAverageText ?? "-"}
                </span>
              </div>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-3xs leading-tight text-muted-foreground">
                  {t("Uptime")}
                </span>
                <span className="truncate text-3xs font-medium leading-tight text-foreground tabular-nums">
                  {formatUptime(host.uptime, t)}
                </span>
              </div>
            </div>
          ) : null}

          {/* Bottom trend chart: CPU % and Memory % */}
          {host.history.length > 0 ? (
            <div className="border-t border-border/50 px-2 py-1">
              <HostResourceTrendChart history={host.history} />
            </div>
          ) : null}

          {/* Collapsible T3 process breakdown */}
          {processes !== null ? (
            <div className="border-t border-border/50">
              <button
                type="button"
                aria-expanded={processesExpanded}
                onClick={() => setProcessesExpanded((open) => !open)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-start text-3xs text-muted-foreground transition-colors outline-none hover:bg-muted/35 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="inline-flex min-w-0 items-center gap-1 font-medium">
                  {processesExpanded ? (
                    <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
                  ) : (
                    <ChevronRightIcon className="size-3 shrink-0" aria-hidden />
                  )}
                  <span className="truncate">
                    {t("{app} processes", { app: FORK.appBaseName })}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums">
                  {totalProcessCount === 1
                    ? t("{count} process", { count: totalProcessCount })
                    : t("{count} processes", { count: totalProcessCount })}
                  {" · "}
                  {formatCpuPercent(processes.cpuPercent)}
                  {" · "}
                  {formatBytes(processes.rssBytes)}
                </span>
              </button>
              {processesExpanded ? (
                <div className="flex flex-col gap-1 border-t border-border/40 bg-muted/15 px-2.5 py-1.5">
                  {processes.rows.map((row) => (
                    <ResourceRowView key={row.id} row={row} />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : processes !== null ? (
        <div className="flex flex-col gap-1 px-2.5 py-2">
          {processes.rows.map((row) => (
            <ResourceRowView key={row.id} row={row} />
          ))}
        </div>
      ) : (
        <div className="flex min-h-20 items-center justify-center px-2.5 py-4 text-center text-2xs text-muted-foreground">
          {t("Loading resource usage…")}
        </div>
      )}

      {/* Reclaimable worktree & cache summary shortcut */}
      {hasQuickReclaimable && activeEnvironmentId !== null ? (
        <div className="border-t border-border/50 p-0.5">
          <PopoverClose
            onClick={() =>
              void navigate({
                to: "/runtime",
                search: { tab: "quick", env: activeEnvironmentId },
              })
            }
            render={
              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-3xs transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
              <span className="truncate font-medium text-success">
                {[
                  safeWorktrees.length > 0
                    ? t("{count} merged WT", { count: safeWorktrees.length })
                    : null,
                  safeCaches.length > 0 ? t("{count} caches", { count: safeCaches.length }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {totalReclaimableBytes > 0 ? (
                <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                  · {formatBytes(totalReclaimableBytes)}
                </span>
              ) : null}
            </span>
            <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          </PopoverClose>
        </div>
      ) : null}

      {/* Bottom footer link matching FooterUsageLimits */}
      <div className="border-t border-border/50 p-0.5">
        <PopoverClose
          onClick={() =>
            void navigate({
              to: "/settings/diagnostics",
              ...(activeEnvironmentId !== null ? { search: { machine: activeEnvironmentId } } : {}),
            })
          }
          render={
            <button
              type="button"
              className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-0.5 text-3xs text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <span>{t("Diagnostics & processes")}</span>
          <ChevronRightIcon className="size-3 shrink-0" aria-hidden />
        </PopoverClose>
      </div>
    </div>
  );
}

export function FooterResources(props: {
  readonly environmentId: EnvironmentId | null;
  readonly environments?: readonly FooterLimitEnvironment[];
  readonly data: FooterResourcesData;
  readonly density: FooterDensity;
  readonly machineLabel: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const {
    environmentId,
    environments = EMPTY_ENVIRONMENTS,
    data,
    density,
    machineLabel,
    open,
    onOpenChange,
  } = props;
  const t = useT();
  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const labels = footerHostResourcesLabels(data.host, data.processes, (free) =>
    t("{free} free", { free }),
  );
  return (
    <FooterChip
      icon={<CpuIcon />}
      density={density}
      tone={data.tone}
      popoverWidth="auto"
      popoverVariant="bare"
      popoverPadding="none"
      ariaLabel={t("Resource usage")}
      fullLabel={labels.full}
      compactLabel={labels.compact}
      open={open}
      onOpenChange={onOpenChange}
    >
      <ResourcesPanel
        scopeEnvironmentId={environmentId}
        environments={environments}
        scopeData={data}
        machineLabel={machineLabel}
        pickedEnvironmentId={pickedEnvironmentId}
        onSelectEnvironment={setPickedEnvironmentId}
      />
    </FooterChip>
  );
}
