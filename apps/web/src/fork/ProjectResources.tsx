// fork: read-only project breakdown inside the sidebar resource popover.
import { useAtomValue } from "@effect/atom-react";
import {
  diskProjects,
  runningProjects,
  type ResourceDetail,
  type ResourceProject,
  type ResourceSort,
} from "@t3tools/client-runtime/fork/hostResources/projects";
import { formatGaugePercent } from "@t3tools/client-runtime/fork/hostResources/summary";
import {
  AuthDiagnosticsReadScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { FORK } from "@t3tools/shared/forkIdentity";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DatabaseIcon,
  GitBranchIcon,
  GlobeIcon,
  MonitorIcon,
  PanelsTopLeftIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";

import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { PopoverClose } from "../components/ui/popover";
import { useT } from "../hooks/useT";
import { formatBytes } from "../lib/formatBytes";
import { cn } from "../lib/utils";
import { useAllQuietThreadShells, useProjects } from "../state/entities";
import { previewEnvironment } from "../state/preview";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useKnownTerminalSessions } from "../state/terminalSessions";
import { useEnvironmentRuntimeQuery } from "./runtime/runtimeStore";
import { useWindowVisible } from "./useWindowVisible";

function DetailName({ item }: { item: ResourceDetail }) {
  const t = useT();
  const icons = {
    agent: BotIcon,
    terminal: TerminalIcon,
    service: GlobeIcon,
    browser: PanelsTopLeftIcon,
    app: MonitorIcon,
    unknown: MonitorIcon,
    worktree: GitBranchIcon,
    workspace: DatabaseIcon,
    "t3-runtime": DatabaseIcon,
    toolchain: DatabaseIcon,
  };
  const Icon = icons[item.source];
  const label =
    item.label ||
    {
      app: FORK.appBaseName,
      agent: t("Agent session"),
      terminal: t("Terminal"),
      service: t("Local server"),
      browser: t("T3 Preview"),
      unknown: t("Unassigned"),
      worktree: t("Worktree folders"),
      workspace: t("Project caches"),
      "t3-runtime": t("App caches"),
      toolchain: t("Tool caches"),
    }[item.source];
  const context =
    item.context ||
    (item.sharedAgent
      ? t("Shared session process")
      : item.source === "unknown" || item.source === "agent"
        ? t("Unassigned")
        : "");
  return (
    <SharedTooltipTrigger
      label={context ? label + " · " + context : label}
      render={<span className="flex min-w-0 items-center gap-1.5 ps-5 text-start text-2xs" />}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className={cn("truncate", context && "max-w-3/5")}>{label}</span>
      {context ? <span className="min-w-0 truncate text-muted-foreground">{context}</span> : null}
    </SharedTooltipTrigger>
  );
}

function UsageTable({
  rows,
  disk,
  sort,
  descending,
  onSort,
}: {
  rows: readonly ResourceProject[];
  disk: boolean;
  sort: ResourceSort;
  descending: boolean;
  onSort: (key: ResourceSort) => void;
}) {
  const t = useT();
  const [selected, setExpanded] = useState<string | null>();
  const expanded = selected === undefined ? rows.find((row) => row.title !== null)?.key : selected;
  const max = rows.reduce((n, row) => (row.title === null ? n : Math.max(n, row[sort] ?? 0)), 0);
  const grid = cn(
    "grid w-full grid-cols-[minmax(0,1fr)_3.25rem_4.25rem] items-center gap-x-2 px-2 text-end tabular-nums",
    sort === "bytes"
      ? "@[22rem]:grid-cols-[minmax(0,1fr)_3.25rem_7.25rem]"
      : "@[22rem]:grid-cols-[minmax(0,1fr)_6.25rem_4.25rem]",
  );
  const Arrow = descending ? ArrowDownIcon : ArrowUpIcon;
  function sortHeading(key: ResourceSort, label: string) {
    return (
      <button
        type="button"
        aria-pressed={sort === key}
        onClick={() => onSort(key)}
        className="inline-flex h-6 cursor-pointer items-center justify-self-end gap-0.5 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:text-foreground"
      >
        {label}
        {sort === key ? <Arrow className="size-3 text-primary" aria-hidden /> : null}
      </button>
    );
  }
  function metrics(item: ResourceProject | ResourceDetail) {
    const project = "details" in item;
    const value = item[sort] ?? 0;
    const bar =
      project && item.title !== null && max > 0 ? (
        <span
          aria-hidden
          className="hidden h-1 w-10 shrink-0 overflow-hidden rounded-full bg-foreground/10 @[22rem]:block"
        >
          <span
            className="block h-full rounded-full bg-primary"
            style={{ width: `${(100 * value) / max}%` }}
          />
        </span>
      ) : null;
    const col = "flex items-center justify-end gap-1 whitespace-nowrap";
    return (
      <>
        <span className={cn(col, project && sort === "cpu" && "font-semibold")}>
          {sort === "cpu" ? bar : null}
          <span className="w-13">{disk ? item.count : formatGaugePercent(item.cpu)}</span>
        </span>
        <span className={cn(col, project && sort === "bytes" && "font-semibold")}>
          {sort === "bytes" ? bar : null}
          <span className="w-17">
            {item.incomplete && item.bytes === 0
              ? "-"
              : (item.incomplete ? "≥ " : "") + formatBytes(item.bytes)}
          </span>
        </span>
      </>
    );
  }
  return (
    <div className="@container flex min-h-0 flex-col px-1 pb-1">
      <div className={cn(grid, "min-h-8 text-2xs text-muted-foreground")}>
        <span className="text-start">{t("Project")}</span>
        {disk ? (
          <>
            <span>{t("Item count")}</span>
            <span>{t("Disk usage")}</span>
          </>
        ) : (
          <>
            {sortHeading("cpu", t("CPU"))}
            {sortHeading("bytes", t("Memory"))}
          </>
        )}
      </div>
      <div className="max-h-72 overflow-y-auto">
        {rows.map((row) => {
          const open = expanded === row.key;
          const shared = row.title === null;
          const Caret = open ? ChevronDownIcon : ChevronRightIcon;
          return (
            <div
              key={row.key}
              className={shared ? "mt-1 border-t border-border/60 pt-1" : undefined}
            >
              <button
                type="button"
                aria-expanded={open}
                className={cn(
                  grid,
                  "h-8 cursor-pointer rounded-md text-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  open && "bg-muted/50",
                  shared && "text-muted-foreground",
                )}
                onClick={() => setExpanded(open ? null : row.key)}
              >
                <span className="flex min-w-0 items-center gap-1.5 text-start font-medium">
                  <Caret className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <SharedTooltipTrigger
                    label={row.title ?? t("Shared & unassigned")}
                    render={<span className="truncate" />}
                  >
                    {row.title ?? t("Shared & unassigned")}
                  </SharedTooltipTrigger>
                </span>
                {metrics(row)}
              </button>
              {open ? (
                <div className="relative py-0.5 before:absolute before:inset-y-1 before:start-3.5 before:border-s before:border-border">
                  {row.details.map((item) => (
                    <div key={item.key} className={cn(grid, "min-h-7 text-2xs text-foreground/85")}>
                      <DetailName item={item} />
                      {metrics(item)}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ProjectResources({
  environmentId,
  cpuCount,
  disk,
}: {
  environmentId: EnvironmentId;
  cpuCount: number;
  disk: boolean;
}) {
  const t = useT();
  const navigate = useNavigate();
  const visible = useWindowVisible();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canDiagnose = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const live = visible && !disk;
  const telemetry = useEnvironmentQuery(
    live && canDiagnose ? serverEnvironment.resourceTelemetry({ environmentId, input: {} }) : null,
  );
  const ports = useEnvironmentQuery(
    live && canRead && canDiagnose
      ? previewEnvironment.discoveredServers({ environmentId, input: {} })
      : null,
  );
  const sessions = useKnownTerminalSessions({
    environmentId: live && canDiagnose ? environmentId : null,
    threadId: null,
  });
  const runtime = useEnvironmentRuntimeQuery(environmentId);
  const projects = useProjects();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const threads = useAllQuietThreadShells();
  const [order, setOrder] = useState<{ sort: ResourceSort; descending: boolean }>({
    sort: "bytes",
    descending: true,
  });
  const sort = disk ? "bytes" : order.sort;
  const data = telemetry.data;
  const rows = disk
    ? runtime.data && diskProjects({ environmentId, projects, runtime: runtime.data })
    : data &&
      runningProjects({
        environmentId,
        projects,
        threads,
        providers: providers ?? [],
        processes: data.processes,
        cpuCount,
        terminals: sessions?.flatMap((s) => (s.state.summary ? [s.state.summary] : [])) ?? [],
        runtime: runtime.data,
        servers: ports.data?.servers ?? [],
        ...order,
      });
  const unavailable = disk
    ? !canRead || runtime.error !== null
    : !canDiagnose || telemetry.error !== null || data?.health.native.status === "unavailable";
  const loading = rows === null || (!disk && data?.health.native.status === "starting");
  const empty = unavailable
    ? t("Project details are unavailable on this device.")
    : loading
      ? t("Loading resource usage…")
      : disk
        ? t("No worktrees or caches found.")
        : t("No running processes could be linked to a project.");
  return (
    <>
      {!rows?.some((row) => row.title !== null) ? (
        <div className="px-4 py-4 text-center text-xs text-muted-foreground">{empty}</div>
      ) : null}
      {rows?.length ? (
        <UsageTable
          key={disk ? "disk" : "run"}
          rows={rows}
          disk={disk}
          sort={sort}
          descending={order.descending}
          onSort={(key) =>
            setOrder({ sort: key, descending: key === sort ? !order.descending : true })
          }
        />
      ) : null}
      <div className="shrink-0 border-t border-border/60 px-3 py-2 text-2xs text-muted-foreground">
        {disk
          ? t("Worktrees and caches only. Nested caches are counted once.")
          : t("Only managed processes. CPU is a share of the entire host.")}
      </div>
      {disk && canRead ? (
        <PopoverClose
          onClick={() =>
            void navigate({ to: "/runtime", search: { tab: "quick", env: environmentId } })
          }
          render={
            <button
              type="button"
              className="flex w-full shrink-0 cursor-pointer items-center justify-between border-t border-border/60 px-3 py-2 text-2xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            />
          }
        >
          {t("Manage worktrees and caches")}
          <ChevronRightIcon className="size-3" aria-hidden />
        </PopoverClose>
      ) : null}
    </>
  );
}
