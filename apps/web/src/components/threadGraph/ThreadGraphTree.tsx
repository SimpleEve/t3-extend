// fork: thread graph. The session tree: who launched whom, and what each is doing.
import type { ScopedThreadRef, ThreadId, TimestampFormat } from "@t3tools/contracts";
import type { ThreadRole } from "@t3tools/shared/threadRoles";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { BotIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type ThreadGraphNodeAccess, ThreadGraphNodeAccessProvider } from "./ThreadGraphNodeAccess";
import { ThreadGraphStatusMark } from "./ThreadGraphStatusMark";
import {
  isEndedThreadStatus,
  type ThreadGraphRow,
  type ThreadGraphTreeNode,
  threadGraphElapsedMs,
  threadGraphRows,
} from "./threadGraph.logic";
import {
  formatThreadGraphElapsed,
  THREAD_GRAPH_STATUS_LABELS,
  threadGraphRoleLabel,
} from "./threadGraphLabels";
import { useThreadGraphModelName } from "./useThreadGraphModelName";

const INDENT_PX = 18;
const ROW_INSET_PX = 4;

const rowPadding = (depth: number) => ({ paddingInlineStart: ROW_INSET_PX + depth * INDENT_PX });

const guideStart = (level: number) => ROW_INSET_PX + (level - 1) * INDENT_PX + 8;

/** The lines that join rows to their parents. A guessed link has a dashed elbow. */
function Guides({ row }: { row: ThreadGraphRow }) {
  const elbow = row.type !== "model" && row.depth > 0;
  const inferred = row.type === "thread" && row.branch.inferred;
  return (
    <>
      {row.trunks.map((level) => (
        <span
          key={level}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 border-s border-border"
          style={{ insetInlineStart: guideStart(level) }}
        />
      ))}
      {elbow ? (
        <span
          aria-hidden
          data-thread-graph-link={inferred ? "inferred" : "recorded"}
          className={cn(
            "pointer-events-none absolute top-0 h-1/2 w-2 rounded-bl-sm border-s border-b",
            inferred ? "border-dashed border-muted-foreground/60" : "border-border",
          )}
          style={{ insetInlineStart: guideStart(row.depth) }}
        />
      ) : null}
      {elbow && row.continues ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 bottom-0 border-s border-border"
          style={{ insetInlineStart: guideStart(row.depth) }}
        />
      ) : null}
    </>
  );
}

function ThreadRow(props: {
  row: Extract<ThreadGraphRow, { type: "thread" }>;
  role: ThreadRole | undefined;
  access: ThreadGraphNodeAccess;
  /** The model's display name. */
  model: string | null;
  current: boolean;
  nowMs: number;
  timestampFormat: TimestampFormat;
  onToggle: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, access, current, model } = props;
  const { node, inferred } = row.branch;
  // A deleted thread only holds the place of the threads under it.
  const deleted = node.deleted === true;
  const roleLabel = deleted ? null : threadGraphRoleLabel(props.role, node.origin, m);
  const elapsedMs = threadGraphElapsedMs(node, props.nowMs);
  const unreachable = access.unreachable !== null;
  return (
    <li
      role="treeitem"
      aria-level={row.depth + 1}
      aria-current={current ? "true" : undefined}
      aria-expanded={row.expanded ?? undefined}
      data-thread-graph-row={node.threadId}
      className={cn(
        "relative flex h-8 items-center rounded-lg",
        current ? "bg-accent" : "hover:bg-accent/60",
      )}
      style={rowPadding(row.depth)}
    >
      <Guides row={row} />
      {row.expanded === null ? (
        <span className="w-4 shrink-0" />
      ) : (
        <button
          type="button"
          onClick={props.onToggle}
          aria-label={
            row.expanded
              ? gt("Collapse {title}", { title: access.title })
              : gt("Expand {title}", { title: access.title })
          }
          className="flex h-6 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className={cn("size-3", row.expanded && "rotate-90")} />
        </button>
      )}
      <Tooltip>
        <TooltipTrigger
          delay={300}
          render={
            <button
              type="button"
              aria-disabled={unreachable ? true : undefined}
              onClick={access.open}
              className={cn(
                "flex h-full min-w-0 flex-1 items-center gap-1.5 ps-1 pe-2 text-start",
                unreachable ? "cursor-default opacity-50" : "cursor-pointer",
              )}
            />
          }
        >
          {deleted ? (
            <span className="size-3.5 shrink-0" />
          ) : (
            <ThreadGraphStatusMark status={node.status} />
          )}
          <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
            {deleted ? null : node.driver === null ? (
              <BotIcon className="size-3.5 text-muted-foreground" />
            ) : (
              <ProviderInstanceIcon
                driverKind={node.driver}
                displayName={node.driver}
                size="compact"
                iconClassName="size-3.5"
                className="z-auto"
              />
            )}
          </span>
          <span
            className={cn(
              "min-w-24 flex-1 truncate text-xs",
              current ? "font-medium text-foreground" : "text-foreground/90",
              !current && isEndedThreadStatus(node.status) && "text-muted-foreground",
            )}
          >
            {access.title}
          </span>
          {roleLabel === null ? null : (
            <span className="shrink-0 text-2xs text-muted-foreground" data-thread-graph-role>
              {roleLabel}
            </span>
          )}
          {row.showModel && model !== null ? (
            <span className="max-w-28 min-w-0 shrink truncate text-2xs text-muted-foreground/70 @max-[22rem]:hidden">
              {model}
            </span>
          ) : null}
          {elapsedMs === null ? null : (
            <span className="min-w-8 shrink-0 text-end text-2xs tabular-nums text-muted-foreground">
              {formatThreadGraphElapsed(elapsedMs, m)}
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="left" align="start" className="max-w-80">
          <div className="flex flex-col gap-1 py-0.5 text-start text-xs">
            <span className="font-medium text-foreground">{access.title}</span>
            {deleted ? null : (
              <span className="text-muted-foreground">
                {[m(THREAD_GRAPH_STATUS_LABELS[node.status]), roleLabel, model]
                  .filter((part) => part !== null)
                  .join(" · ")}
              </span>
            )}
            {deleted || node.createdAt === null ? null : (
              <span className="text-muted-foreground">
                {gt("Started {time}", {
                  time: formatDayAwareTimestamp(
                    DateTime.formatIso(node.createdAt),
                    props.timestampFormat,
                    props.nowMs,
                    undefined,
                    m,
                  ),
                })}
              </span>
            )}
            {deleted ? null : (
              <span className="text-muted-foreground">
                {gt("Runs on {machine}", { machine: access.machine })}
              </span>
            )}
            {inferred ? (
              <span className="text-muted-foreground">
                {gt("Launcher guessed from the first message.")}
              </span>
            ) : null}
            {access.unreachable === null ? null : (
              <span className="text-warning">{access.unreachable}</span>
            )}
            {node.promptHead === null ? null : (
              <span className="line-clamp-6 whitespace-pre-wrap break-words border-t pt-1 text-foreground/80">
                {node.promptHead}
              </span>
            )}
          </div>
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

export function ThreadGraphTree(props: {
  tree: ThreadGraphTreeNode;
  roles: ReadonlyMap<ThreadId, ThreadRole>;
  panelRef: ScopedThreadRef;
  nowMs: number;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const modelName = useThreadGraphModelName();
  const [expandedOverrides, setExpandedOverrides] = useState<ReadonlyMap<ThreadId, boolean>>(
    () => new Map(),
  );
  const [endedOverrides, setEndedOverrides] = useState<ReadonlyMap<ThreadId, boolean>>(
    () => new Map(),
  );
  const rows = threadGraphRows({
    tree: props.tree,
    currentThreadId: props.panelRef.threadId,
    expandedOverrides,
    endedOverrides,
  });
  return (
    <ul role="tree" aria-label={gt("Thread tree")} className="flex flex-col px-1 py-1">
      {rows.map((row) => {
        if (row.type === "model") {
          return (
            <li
              key={`model:${row.parentId}`}
              role="presentation"
              className="relative flex h-6 items-center pe-2 text-2xs text-muted-foreground/80"
              style={rowPadding(row.depth)}
            >
              <Guides row={row} />
              <span className="truncate ps-5">
                {gt("{count} threads, all on {model}", {
                  count: row.count,
                  model: modelName(row.node) ?? row.model,
                })}
              </span>
            </li>
          );
        }
        if (row.type === "ended") {
          return (
            <li
              key={`ended:${row.parentId}`}
              role="presentation"
              className="relative flex h-7 items-center pe-2"
              style={rowPadding(row.depth)}
            >
              <Guides row={row} />
              <button
                type="button"
                aria-expanded={row.open}
                onClick={() =>
                  setEndedOverrides((current) => new Map(current).set(row.parentId, !row.open))
                }
                className="flex h-6 cursor-pointer items-center gap-1 rounded text-2xs text-muted-foreground hover:text-foreground"
              >
                <ChevronRightIcon className={cn("size-3 w-4", row.open && "rotate-90")} />
                <span>{gt("{count} ended", { count: row.count })}</span>
                {row.failed > 0 ? (
                  <span className="text-destructive">
                    {gt("{count} failed", { count: row.failed })}
                  </span>
                ) : null}
              </button>
            </li>
          );
        }
        const id = row.branch.node.threadId;
        return (
          <ThreadGraphNodeAccessProvider key={id} panelRef={props.panelRef} node={row.branch.node}>
            {(access) => (
              <ThreadRow
                row={row}
                role={props.roles.get(id)}
                access={access}
                model={modelName(row.branch.node)}
                current={id === props.panelRef.threadId}
                nowMs={props.nowMs}
                timestampFormat={props.timestampFormat}
                onToggle={() =>
                  setExpandedOverrides((current) => new Map(current).set(id, !row.expanded))
                }
              />
            )}
          </ThreadGraphNodeAccessProvider>
        );
      })}
    </ul>
  );
}
