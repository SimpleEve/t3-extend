// fork: thread graph. The read-only right panel page for the tree the current thread belongs to.
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { ScopedThreadRef, ThreadRelationGraph } from "@t3tools/contracts";
import { inferThreadRoles } from "@t3tools/shared/threadRoles";
import { useGT } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { threadRelationGraphEnvironment } from "../../state/threadRelationGraph";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { buildThreadGraphTree } from "./threadGraph.logic";
import { ThreadGraphComms } from "./ThreadGraphComms";
import { ThreadGraphTree } from "./ThreadGraphTree";

function Notice({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 px-4 text-center">
      <p className="text-xs font-medium text-foreground">{title}</p>
      {description === undefined ? null : (
        <p className="text-2xs text-muted-foreground">{description}</p>
      )}
    </div>
  );
}

function ThreadGraphView(props: { graph: ThreadRelationGraph; threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const minute = useNowMinute();
  // Node times come from the server, so elapsed time is measured on its clock.
  const nowMs = toServerClock(props.threadRef.environmentId, Date.parse(`${minute}Z`));
  const { graph } = props;
  const [view, setView] = useState<"tree" | "comms">("tree");
  const tree = buildThreadGraphTree(graph);
  const roles = inferThreadRoles(graph);
  // A deleted thread's place is not a thread.
  const threadCount = graph.nodes.filter((node) => node.deleted !== true).length;
  const running = graph.nodes.filter((node) => node.status === "running").length;
  const attention = graph.nodes.filter((node) => node.status === "attention").length;
  const hasInferred = view === "tree" && graph.edges.some((edge) => edge.inferred === true);
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-2 text-2xs text-muted-foreground">
        <ToggleGroup
          aria-label={gt("Thread graph view")}
          className="shrink-0"
          variant="segmented"
          value={[view]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "tree" || next === "comms") setView(next);
          }}
        >
          <Toggle value="tree">{gt("Tree", { $context: "thread graph view" })}</Toggle>
          <Toggle value="comms">{gt("Messages", { $context: "thread graph view" })}</Toggle>
        </ToggleGroup>
        <span className="ms-auto flex min-w-0 items-center gap-2 overflow-hidden pe-1 whitespace-nowrap">
          {attention > 0 ? (
            <span className="text-warning">
              {gt("{count, plural, one {{count} needs you} other {{count} need you}}", {
                count: attention,
              })}
            </span>
          ) : null}
          {running > 0 ? <span>{gt("{count} running", { count: running })}</span> : null}
          <span className="@max-[22rem]:hidden">
            {gt("{count, plural, one {{count} thread} other {{count} threads}}", {
              count: threadCount,
            })}
          </span>
        </span>
      </div>
      {tree === null ? null : view === "comms" ? (
        <ThreadGraphComms
          key={graph.rootThreadId}
          graph={graph}
          tree={tree}
          panelRef={props.threadRef}
          nowMs={nowMs}
          timestampFormat={timestampFormat}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ThreadGraphTree
            key={graph.rootThreadId}
            tree={tree}
            roles={roles}
            panelRef={props.threadRef}
            nowMs={nowMs}
            timestampFormat={timestampFormat}
          />
          {graph.nodes.length === 1 ? (
            <p className="px-4 py-2 text-xs text-muted-foreground">
              {gt("This thread has not launched other threads, and none launched it.")}
            </p>
          ) : null}
        </div>
      )}
      {hasInferred || graph.truncated === true ? (
        <div className="flex shrink-0 flex-col gap-1 border-t px-3 py-1.5 text-2xs text-muted-foreground">
          {hasInferred ? (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="w-4 border-t border-dashed border-muted-foreground/60" />
              {gt("Dashed line: launcher guessed from the first message")}
            </span>
          ) : null}
          {graph.truncated === true ? (
            <span>
              {gt("This tree is too large to show in full. Showing {count} threads.", {
                count: threadCount,
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function ThreadGraphSubscription({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    threadRelationGraphEnvironment.graph({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  const errorText =
    query.error === null
      ? null
      : query.failure?._tag !== "ThreadRelationGraphError"
        ? query.error
        : query.failure.reason === "not_found"
          ? gt("This thread is no longer here.")
          : gt("Could not load the thread graph.");
  const retry = (
    <Button size="xs" variant="outline" onClick={query.refresh}>
      {gt("Retry")}
    </Button>
  );
  if (query.data === null) {
    return errorText === null ? (
      <Notice title={gt("Loading thread graph…")} />
    ) : (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
        <p role="alert" className="text-xs text-muted-foreground">
          {errorText}
        </p>
        {retry}
      </div>
    );
  }
  return (
    <>
      {errorText === null ? null : (
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-2xs text-warning">
          <span role="alert" className="min-w-0 flex-1">
            {errorText}
          </span>
          {retry}
        </div>
      )}
      <ThreadGraphView graph={query.data} threadRef={threadRef} />
    </>
  );
}

export default function ThreadGraphPanel(props: { threadRef: ScopedThreadRef; visible: boolean }) {
  const gt = useGT();
  const environment = useEnvironment(props.threadRef.environmentId);
  const serverConfig = environment?.serverConfig ?? null;
  return (
    <div className="@container flex h-full min-h-0 w-full flex-col bg-background" data-thread-graph>
      {serverConfig !== null && serverConfig.threadRelationGraph !== true ? (
        <Notice
          title={gt("Thread graph is not available")}
          description={gt("Update T3 Extend on this machine to see the thread graph.")}
        />
      ) : props.visible ? (
        // Unmounting ends the subscription: a hidden graph reads nothing.
        <ThreadGraphSubscription threadRef={props.threadRef} />
      ) : null}
    </div>
  );
}
