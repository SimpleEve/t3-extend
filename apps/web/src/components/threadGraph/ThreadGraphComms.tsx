// fork: thread graph. Who is messaging whom: a fixed drawing, redrawn only when data or width change.
import type {
  ScopedThreadRef,
  ThreadId,
  ThreadRelationGraph,
  ThreadRelationMessage,
  ThreadRelationNode,
  TimestampFormat,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { threadRelationGraphEnvironment } from "../../state/threadRelationGraph";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type ThreadGraphNodeAccess, ThreadGraphNodeAccessProvider } from "./ThreadGraphNodeAccess";
import { ThreadGraphStatusMark } from "./ThreadGraphStatusMark";
import {
  COMMS_NODE_HEIGHT,
  drawThreadCommsLines,
  layoutThreadComms,
  type ThreadGraphTreeNode,
  type ThreadMessagePair,
  threadCommsStrokeWidth,
  threadMessagePairs,
  threadPairKey,
} from "./threadGraph.logic";

interface MessageListProps {
  readonly panelRef: ScopedThreadRef;
  readonly pair: ThreadMessagePair;
  readonly edges: ThreadRelationGraph["edges"];
  readonly ends: ReadonlyMap<ThreadId, ThreadGraphNodeAccess>;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly onClose: () => void;
}

function MessageList(props: MessageListProps) {
  const gt = useGT();
  const m = useMessages();
  const { pair, ends } = props;
  const query = useEnvironmentQuery(
    threadRelationGraphEnvironment.messages({
      environmentId: props.panelRef.environmentId,
      input: { a: pair.a, b: pair.b },
    }),
  );
  const { refresh } = query;
  const revision = `${pair.count}:${pair.lastAt}`;
  const loadedRevision = useRef(revision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches the server's message list when the streamed count for this pair moves
  useEffect(() => {
    if (loadedRevision.current === revision) return;
    loadedRevision.current = revision;
    refresh();
  }, [revision, refresh]);
  const first = ends.get(pair.a)!;
  const second = ends.get(pair.b)!;
  // The first thing a thread received launched it only when its sender is the one that did.
  const isLaunch = (message: ThreadRelationMessage) =>
    message.opening === true &&
    props.edges.some(
      (edge) =>
        (edge.kind === "launch" || edge.kind === "spawn") &&
        edge.from === message.senderThreadId &&
        edge.to === message.threadId,
    );
  return (
    <section
      aria-label={gt("Messages between {a} and {b}", { a: first.title, b: second.title })}
      className="flex max-h-1/2 min-h-0 shrink-0 flex-col border-t"
    >
      <div className="flex shrink-0 items-center gap-2 py-1 ps-3 pe-1.5">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium">
          {first.title} · {second.title}
        </h3>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Close message list")}
          onClick={props.onClose}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto px-1 pb-1">
        {query.error === null ? null : (
          <div className="flex items-center gap-2 px-2 py-1">
            <p role="alert" className="min-w-0 flex-1 text-2xs text-warning">
              {gt("Could not load these messages.")}
            </p>
            <Button size="xs" variant="outline" onClick={refresh}>
              {gt("Retry")}
            </Button>
          </div>
        )}
        {query.data === null ? (
          query.error === null ? (
            <p className="px-2 py-1 text-2xs text-muted-foreground">{gt("Loading messages…")}</p>
          ) : null
        ) : (
          <>
            {query.data.hasEarlier ? (
              <p className="px-2 py-1 text-2xs text-muted-foreground">
                {gt("Only the latest {count} messages are shown.", {
                  count: query.data.messages.length,
                })}
              </p>
            ) : null}
            <ol>
              {query.data.messages.map((message) => {
                const recipient = ends.get(message.threadId);
                const sender = ends.get(message.senderThreadId);
                const unreachable = recipient?.unreachable ?? null;
                return (
                  <li key={message.messageId}>
                    <button
                      type="button"
                      data-thread-graph-message={message.messageId}
                      aria-disabled={unreachable === null ? undefined : true}
                      onClick={() => recipient?.openMessage(message)}
                      className={cn(
                        "flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-start",
                        unreachable === null
                          ? "cursor-pointer hover:bg-accent/60"
                          : "cursor-default opacity-50",
                      )}
                    >
                      <span className="flex items-center gap-1 text-2xs text-muted-foreground">
                        <span className="min-w-0 truncate">{sender?.title}</span>
                        <ArrowRightIcon aria-label={gt("to")} className="size-3 shrink-0" />
                        <span className="min-w-0 truncate">{recipient?.title}</span>
                        {isLaunch(message) ? (
                          <span className="shrink-0 rounded border px-1">
                            {gt("Launch message")}
                          </span>
                        ) : null}
                        <span className="ms-auto shrink-0 ps-1 tabular-nums">
                          {formatDayAwareTimestamp(
                            DateTime.formatIso(message.createdAt),
                            props.timestampFormat,
                            props.nowMs,
                            undefined,
                            m,
                          )}
                        </span>
                      </span>
                      <span className="line-clamp-2 break-words whitespace-pre-line text-xs text-foreground/90">
                        {message.preview}
                      </span>
                      {unreachable === null ? null : (
                        <span className="text-2xs text-warning">{unreachable}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </section>
  );
}

/** Resolves both ends of a pair, as each may live on a different machine. */
function SelectedPair(
  props: Omit<MessageListProps, "ends"> & {
    readonly first: ThreadRelationNode;
    readonly second: ThreadRelationNode;
  },
) {
  const { first, second, ...list } = props;
  return (
    <ThreadGraphNodeAccessProvider panelRef={props.panelRef} node={first}>
      {(firstAccess) => (
        <ThreadGraphNodeAccessProvider panelRef={props.panelRef} node={second}>
          {(secondAccess) => (
            <MessageList
              {...list}
              ends={
                new Map([
                  [first.threadId, firstAccess],
                  [second.threadId, secondAccess],
                ])
              }
            />
          )}
        </ThreadGraphNodeAccessProvider>
      )}
    </ThreadGraphNodeAccessProvider>
  );
}

export function ThreadGraphComms(props: {
  graph: ThreadRelationGraph;
  tree: ThreadGraphTreeNode;
  panelRef: ScopedThreadRef;
  nowMs: number;
  timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const [width, setWidth] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const measure = (element: HTMLDivElement | null) => {
    if (element === null) return;
    setWidth(element.clientWidth);
    return observeResize(element, () => setWidth(element.clientWidth));
  };
  const pairs = threadMessagePairs(props.graph);
  if (pairs.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-xs text-muted-foreground">
        {gt("No messages between these threads yet.")}
      </p>
    );
  }
  const nodes = new Map(props.graph.nodes.map((node) => [node.threadId, node]));
  const layout = layoutThreadComms(props.tree, pairs, width);
  const lines = drawThreadCommsLines(layout, pairs);
  const selected = pairs.find((pair) => threadPairKey(pair) === selectedKey) ?? null;
  const toggle = (key: string) => setSelectedKey(key === selectedKey ? null : key);
  const plainTitle = (threadId: ThreadId) =>
    nodes.get(threadId)?.title?.trim() || gt("Untitled thread");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={measure} className="min-h-0 flex-1 overflow-auto">
        {width === 0 ? null : (
          <div className="relative" style={{ width: layout.width, height: layout.height }}>
            {/* The count buttons are the accessible way to pick a line. */}
            <svg aria-hidden width={layout.width} height={layout.height} className="absolute">
              {lines.map((line) => {
                const key = threadPairKey(line.pair);
                return (
                  <g
                    key={key}
                    data-thread-graph-line={`${line.pair.a} ${line.pair.b}`}
                    onClick={() => toggle(key)}
                  >
                    <path
                      d={line.path}
                      fill="none"
                      strokeWidth={threadCommsStrokeWidth(line.pair.count)}
                      className={
                        key === selectedKey ? "stroke-primary" : "stroke-muted-foreground/40"
                      }
                    />
                    <path
                      d={line.path}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14}
                      className="cursor-pointer"
                      pointerEvents="stroke"
                    />
                  </g>
                );
              })}
            </svg>
            {layout.boxes.map((box) => (
              <ThreadGraphNodeAccessProvider
                key={box.threadId}
                panelRef={props.panelRef}
                node={nodes.get(box.threadId)!}
              >
                {(access) => (
                  <Tooltip>
                    <TooltipTrigger
                      delay={300}
                      render={
                        <button
                          type="button"
                          data-thread-graph-comms-node={box.threadId}
                          aria-current={
                            box.threadId === props.panelRef.threadId ? "true" : undefined
                          }
                          aria-disabled={access.unreachable === null ? undefined : true}
                          onClick={access.open}
                          className={cn(
                            "absolute flex items-center gap-1 rounded-lg border px-1.5 text-start",
                            box.threadId === props.panelRef.threadId
                              ? "border-ring bg-accent"
                              : "bg-card",
                            access.unreachable === null
                              ? "cursor-pointer hover:bg-accent"
                              : "cursor-default text-muted-foreground",
                          )}
                          style={{
                            left: box.x,
                            top: box.y,
                            width: layout.nodeWidth,
                            height: COMMS_NODE_HEIGHT,
                          }}
                        />
                      }
                    >
                      <ThreadGraphStatusMark status={nodes.get(box.threadId)!.status} />
                      <span className="min-w-0 truncate text-2xs">{access.title}</span>
                    </TooltipTrigger>
                    <TooltipPopup side="top" className="max-w-72">
                      <div className="flex flex-col gap-0.5 text-start text-xs">
                        <span>{access.title}</span>
                        {access.unreachable === null ? null : (
                          <span className="text-warning">{access.unreachable}</span>
                        )}
                      </div>
                    </TooltipPopup>
                  </Tooltip>
                )}
              </ThreadGraphNodeAccessProvider>
            ))}
            {lines.map((line) => {
              const key = threadPairKey(line.pair);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === selectedKey}
                  aria-label={gt(
                    "{count, plural, one {{count} message between {a} and {b}} other {{count} messages between {a} and {b}}}",
                    {
                      count: line.pair.count,
                      a: plainTitle(line.pair.a),
                      b: plainTitle(line.pair.b),
                    },
                  )}
                  onClick={() => toggle(key)}
                  className={cn(
                    "absolute flex h-4 min-w-5 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border bg-background px-1 text-2xs tabular-nums",
                    key === selectedKey
                      ? "border-primary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  style={{ left: line.label.x, top: line.label.y }}
                >
                  {line.pair.count}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {selected === null ? (
        <p className="shrink-0 border-t px-3 py-1.5 text-2xs text-muted-foreground">
          {gt("Select a line to read its messages.")}
        </p>
      ) : (
        <SelectedPair
          key={threadPairKey(selected)}
          panelRef={props.panelRef}
          pair={selected}
          edges={props.graph.edges}
          first={nodes.get(selected.a)!}
          second={nodes.get(selected.b)!}
          nowMs={props.nowMs}
          timestampFormat={props.timestampFormat}
          onClose={() => setSelectedKey(null)}
        />
      )}
    </div>
  );
}
