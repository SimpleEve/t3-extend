// fork: thread graph
import type { ThreadRelationNodeStatus } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { CheckIcon, CircleAlertIcon } from "lucide-react";

import { THREAD_GRAPH_STATUS_LABELS } from "./threadGraphLabels";

/** Each status has its own shape. All are static: a graph can stay open for hours. */
export function ThreadGraphStatusMark({ status }: { status: ThreadRelationNodeStatus }) {
  const m = useMessages();
  return (
    <span
      role="img"
      aria-label={m(THREAD_GRAPH_STATUS_LABELS[status])}
      data-thread-graph-status={status}
      className="inline-flex size-3.5 shrink-0 items-center justify-center"
    >
      {status === "attention" ? (
        <CircleAlertIcon className="size-3.5 text-warning" />
      ) : status === "completed" ? (
        <CheckIcon className="size-3.5 text-muted-foreground" />
      ) : status === "running" ? (
        <span className="size-2 rounded-full bg-info" />
      ) : status === "failed" ? (
        <span className="size-2 rounded-full bg-destructive" />
      ) : status === "stopped" ? (
        <span className="size-1.5 rounded-xs bg-muted-foreground/60" />
      ) : (
        <span
          className={
            status === "idle"
              ? "size-2 rounded-full border-2 border-muted-foreground/60"
              : "size-2 rounded-full border border-dashed border-muted-foreground/70"
          }
        />
      )}
    </span>
  );
}
