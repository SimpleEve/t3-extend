// fork: thread graph
import type { ThreadRelationNode, ThreadRelationNodeStatus } from "@t3tools/contracts";
import type { ThreadMainRole, ThreadRole, ThreadSubRole } from "@t3tools/shared/threadRoles";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { splitElapsed } from "./threadGraph.logic";

export const THREAD_GRAPH_STATUS_LABELS: Record<ThreadRelationNodeStatus, string> = {
  running: msg("Running", { $context: "agent status" }),
  idle: msg("Idle", { $context: "agent status" }),
  attention: msg("Needs you", { $context: "agent status" }),
  completed: msg("Done", { $context: "agent status" }),
  failed: msg("Failed", { $context: "agent status" }),
  stopped: msg("Stopped", { $context: "agent status" }),
  unknown: msg("Unknown", { $context: "agent status" }),
};

const MAIN_ROLE_LABELS: Record<ThreadMainRole, string> = {
  lead: msg("Lead", { $context: "role in a thread graph" }),
  coordinator: msg("Coordinator", { $context: "role in a thread graph" }),
  worker: msg("Worker", { $context: "role in a thread graph" }),
};

const SUB_ROLE_LABELS: Record<ThreadSubRole, string> = {
  plan: msg("Plan", { $context: "job in a thread graph" }),
  implement: msg("Implement", { $context: "job in a thread graph" }),
  test: msg("Test", { $context: "job in a thread graph" }),
  review: msg("Review", { $context: "job in a thread graph" }),
  fix: msg("Fix", { $context: "job in a thread graph" }),
};

/** What a thread without a role is called, from how it came to be. */
const BRANCH_LABELS: Partial<Record<NonNullable<ThreadRelationNode["origin"]>, string>> = {
  fork: msg("Fork", { $context: "role in a thread graph" }),
  "side-chat": msg("Side chat"),
};

/** "Worker · Test", or the main role alone when the prompt says nothing; null for no role. */
export function threadGraphRoleLabel(
  role: ThreadRole | undefined,
  origin: ThreadRelationNode["origin"],
  resolve: MessageResolver,
): string | null {
  if (role?.main == null) {
    const label = origin === null ? undefined : BRANCH_LABELS[origin];
    return label === undefined ? null : resolve(label);
  }
  const main = resolve(MAIN_ROLE_LABELS[role.main]);
  return role.sub === null ? main : `${main} · ${resolve(SUB_ROLE_LABELS[role.sub])}`;
}

/** Minutes are the finest unit, as the clock behind it ticks once a minute. */
export function formatThreadGraphElapsed(elapsedMs: number, resolve: MessageResolver): string {
  const { days, hours, minutes } = splitElapsed(elapsedMs);
  if (days > 0) return resolve(msg("{days}d {hours}h", { days, hours }));
  if (hours > 0) return resolve(msg("{hours}h {minutes}m", { hours, minutes }));
  return minutes > 0
    ? resolve(msg("{minutes}m", { minutes }))
    : resolve(msg("under 1m", { $context: "elapsed time" }));
}
