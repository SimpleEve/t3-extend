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
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CpuIcon,
  FolderIcon,
  HardDriveIcon,
  ChartLineIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { Button } from "../components/ui/button";
import { PopoverClose } from "../components/ui/popover";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useT } from "../hooks/useT";
import { formatBytes } from "../lib/formatBytes";
import { cn } from "../lib/utils";
import { environmentHostPressureAtom } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { FOOTER_TONE_CLASS, FooterChip } from "./FooterChip";
import { type FooterChipSize, type FooterDensity, footerChipSize } from "./footerDensity.logic";
import { FooterEnvironmentSwitcher } from "./FooterEnvironmentSwitcher";
import type { FooterLimitEnvironment } from "./footerLimits.logic";
import { type FooterResourceSummary, footerHostResourcesLabels } from "./footerResources.logic";
import { HostResourceTrendChart } from "./HostResourceTrendChart";
import { ResourceArcGauge } from "./ResourceArcGauge";
import { refreshForkRuntimeEnvironment } from "./runtime/runtimeStore";
import { ProjectResources } from "./ProjectResources";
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

  const hostQuery = panelOpen ? liveHost : backgroundHost;
  const heldHost = useHeldValue(hostEnvironmentId, hostQuery.data);
  // Only older or unavailable hosts need process totals for the collapsed chip.
  const fallback = useEnvironmentQuery(
    visible &&
      diagEnvironmentId !== null &&
      heldHost === null &&
      (hostQuery.error !== null || !canReadHost)
      ? serverEnvironment.resourceTelemetry({
          environmentId: diagEnvironmentId,
          input: { cadence: "background" },
        })
      : null,
  );
  const total = useHeldValue(
    heldHost === null ? diagEnvironmentId : null,
    fallback.data?.groups.allT3 ?? null,
  );
  if (hostEnvironmentId === null && diagEnvironmentId === null) return null;
  const host = heldHost === null ? null : summarizeHostResourcesOverview(heldHost, pressure);
  if (host === null && total === null) return null;

  const refresh = () => {
    if (hostEnvironmentId !== null) hostQuery.refresh();
    if (total !== null) fallback.refresh();
  };

  return {
    host,
    pressure,
    processes:
      total === null
        ? null
        : { cpuPercent: total.currentCpuPercent, rssBytes: total.currentRssBytes },
    tone: host?.worstTone ?? "ok",
    isPending: hostQuery.isPending,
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
            {t("View all disks in host details")}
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
  const navigate = useNavigate();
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
  const disk = host?.disk ?? null;
  const hasMultipleDisks = disk !== null && disk.disks.length > 1;
  const narrow = useMediaQuery({ max: 720 });
  const [detail, setDetail] = useState<"projects" | "host" | null>(null);
  const [pinned, setPinned] = useState(false);
  const [diskTab, setDiskTab] = useState(false);
  const [hours, setHours] = useState(24);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const focusDetail = useRef(false);
  const restoreFocus = useRef(false);
  const timer = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current !== null) globalThis.clearTimeout(timer.current);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel pending pointer previews on unmount
  useEffect(
    () => () => {
      if (timer.current !== null) globalThis.clearTimeout(timer.current);
    },
    [],
  );
  const show = (next: typeof detail, lock = false) => {
    cancel();
    setDetail(next);
    setPinned(lock);
  };
  const close = () => {
    show(null);
    restoreFocus.current = true;
  };
  const preview = (next: typeof detail) => {
    cancel();
    if (!narrow && !pinned) timer.current = globalThis.setTimeout(() => show(next), 140);
  };
  const canDiagnose = useEnvironmentScope(activeEnvironmentId, AuthDiagnosticsReadScope);
  const title = detail === "projects" ? t("Project usage") : t("Host details");
  const card = cn(
    "flex max-h-(--available-height) max-w-[calc(100vw-2rem)] shrink-0 flex-col",
    POPOVER_CARD_CLASS,
  );
  return (
    <div
      className="flex items-end gap-1.5"
      ref={(node) => {
        if (node && restoreFocus.current) {
          trigger.current?.focus({ preventScroll: true });
          restoreFocus.current = false;
        }
      }}
      onPointerLeave={() => preview(null)}
      onPointerEnter={cancel}
      onKeyDownCapture={(event) => {
        if (event.key === "Escape" && detail) {
          event.stopPropagation();
          event.preventDefault();
          close();
        }
      }}
    >
      <div className={cn(card, "w-76", narrow && detail !== null && "hidden")}>
        <div
          className="flex min-h-10 shrink-0 items-center gap-1.5 border-b border-border/50 px-2.5"
          onMouseEnter={() => preview(null)}
        >
          <span className="shrink-0 text-xs font-semibold">{t("Resource usage")}</span>
          <FooterEnvironmentSwitcher
            environments={environments}
            activeEnvironmentId={activeEnvironmentId}
            scopeEnvironmentId={scopeEnvironmentId}
            fallbackLabel={machineLabel}
            onSelectEnvironment={(id) => {
              show(null);
              onSelectEnvironment(id);
            }}
          />
          <div className="ms-auto shrink-0">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("Refresh resources")}
              aria-busy={activeData?.isPending}
              disabled={activeData === null || activeData.isPending}
              onClick={() => {
                activeData?.refresh();
                if (activeEnvironmentId !== null && detail === "projects")
                  refreshForkRuntimeEnvironment(activeEnvironmentId);
              }}
            >
              <RefreshIcon size="xs" refreshing={activeData?.isPending ?? false} />
            </Button>
          </div>
        </div>
        <div onMouseEnter={() => preview(null)}>
          {host ? (
            <div className="grid grid-cols-3 gap-0.5 px-2 py-3">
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
                      primaryCaption={t("{available} free", {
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
                        host.diskTone === "ok"
                          ? "text-foreground"
                          : FOOTER_TONE_CLASS[host.diskTone],
                      )}
                      {...(hasMultipleDisks
                        ? {
                            onClick: () => show("host", true),
                            ariaLabel: t("View all disks in host details"),
                            ariaExpanded: detail === "host",
                          }
                        : {})}
                    />
                  </div>
                }
                label={<DiskGaugeTooltip host={host} pressure={pressure} />}
              />
            </div>
          ) : (
            <div className="px-3 py-5 text-center text-xs text-muted-foreground">
              {activeData?.processes ? t("Host metrics unavailable") : t("Loading resource usage…")}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-0.5 border-t border-border/50 p-1">
          {(["projects", "host"] as const).map((key) => {
            const Icon = key === "host" ? ChartLineIcon : FolderIcon;
            return (
              <button
                key={key}
                type="button"
                aria-expanded={detail === key}
                className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-expanded:bg-primary/10 aria-expanded:font-medium"
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse") preview(key);
                }}
                onFocus={(event) => {
                  if (
                    !restoreFocus.current &&
                    !narrow &&
                    event.currentTarget.matches(":focus-visible")
                  ) {
                    trigger.current = event.currentTarget;
                    show(key);
                  }
                }}
                onClick={(event) => {
                  trigger.current = event.currentTarget;
                  const shouldOpen = !pinned || detail !== key;
                  focusDetail.current = shouldOpen && (event.detail === 0 || narrow);
                  show(shouldOpen ? key : null, shouldOpen);
                }}
              >
                <Icon
                  className={cn(
                    "size-3.5",
                    detail === key ? "text-primary" : "text-muted-foreground",
                  )}
                  aria-hidden
                />
                {key === "host" ? t("Host details") : t("Project usage")}
                <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground" aria-hidden />
              </button>
            );
          })}
        </div>
      </div>
      {detail !== null && (
        <div
          className={cn(card, "w-96 overflow-hidden")}
          onMouseEnter={cancel}
          onFocus={cancel}
          ref={(node) => {
            if (node && focusDetail.current) {
              node
                .querySelector<HTMLButtonElement>("button[aria-pressed=true]")
                ?.focus({ preventScroll: true });
              focusDetail.current = false;
            }
          }}
        >
          <div className="flex min-h-10 shrink-0 items-center gap-1.5 border-b border-border/50 px-2.5">
            {narrow ? (
              <Button size="icon-xs" variant="ghost-muted" aria-label={t("Back")} onClick={close}>
                <ChevronLeftIcon />
              </Button>
            ) : null}
            <span className="me-auto truncate text-xs font-semibold">{title}</span>
            {detail === "projects" ? (
              <ToggleGroup
                aria-label={title}
                value={[diskTab ? "disk" : "run"]}
                onValueChange={(values) => {
                  if (values[0]) setDiskTab(values[0] === "disk");
                }}
              >
                <Toggle value="run">{t("Running")}</Toggle>
                <Toggle value="disk">{t("Disk")}</Toggle>
              </ToggleGroup>
            ) : (
              <ToggleGroup
                aria-label={t("Time range")}
                value={[String(hours)]}
                onValueChange={(values) => {
                  if (values[0]) setHours(Number(values[0]));
                }}
              >
                <Toggle value="1">{t("1 hour")}</Toggle>
                <Toggle value="24">{t("24 hours")}</Toggle>
              </ToggleGroup>
            )}
            {!narrow ? (
              <Button size="icon-xs" variant="ghost-muted" aria-label={t("Close")} onClick={close}>
                <XIcon />
              </Button>
            ) : null}
          </div>
          {detail === "projects" && activeEnvironmentId !== null ? (
            <ProjectResources
              key={activeEnvironmentId}
              environmentId={activeEnvironmentId}
              cpuCount={host?.cpuCount ?? 0}
              disk={diskTab}
            />
          ) : (
            <div className="min-h-0 overflow-y-auto">
              {host ? (
                <div className="space-y-2.5 px-3 py-2.5">
                  <HostResourceTrendChart key={hours} history={host.history} hours={hours} />
                  <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 border-t border-border/50 pt-2.5 text-2xs tabular-nums">
                    {[
                      [
                        t("Memory used"),
                        formatBytePair(host.memoryUsedBytes, host.memoryTotalBytes),
                      ],
                      [
                        t("Disk used"),
                        disk
                          ? formatBytePair(disk.primary.usedBytes, disk.primary.totalBytes)
                          : null,
                      ],
                      [t("Download"), formatRate(host.networkRxBytesPerSecond)],
                      [t("Upload"), formatRate(host.networkTxBytesPerSecond)],
                      [t("Load 1/5/15"), host.loadAverageText],
                      [t("Uptime"), formatUptime(host.uptime, t)],
                    ].map(([label, value]) =>
                      value && value !== "-" ? (
                        <div key={label} className="contents">
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="text-end">{value}</dd>
                        </div>
                      ) : null,
                    )}
                  </dl>
                  {hasMultipleDisks ? (
                    <div className="space-y-2 border-t border-border/50 pt-2">
                      {disk.disks.map((volume) => (
                        <DiskVolumeRow key={volume.mount} disk={volume} />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="p-4 text-center text-xs text-muted-foreground">
                  {t("Host metrics unavailable")}
                </div>
              )}
              {canDiagnose && activeEnvironmentId !== null ? (
                <PopoverClose
                  onClick={() =>
                    void navigate({
                      to: "/settings/diagnostics",
                      search: { machine: activeEnvironmentId },
                    })
                  }
                  render={
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center justify-between border-t border-border/50 px-3 py-2 text-2xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    />
                  }
                >
                  {t("Diagnostics & processes")}
                  <ChevronRightIcon className="size-3" aria-hidden />
                </PopoverClose>
              ) : null}
            </div>
          )}
        </div>
      )}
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
