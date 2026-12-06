// fork: thread graph
import type { ThreadRelationNode, ThreadRelationNodeStatus } from "@t3tools/contracts";
import type { ThreadMainRole, ThreadRole, ThreadSubRole } from "@t3tools/shared/threadRoles";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { splitElapsed } from "./threadGraph.logic";

export const THREAD_GRAPH_STATUS_LABELS: Record<ThreadRelationNodeStatus, string | Msg> = {
  running: msg({ context: "agent status" })`Running`,
  idle: msg({ context: "agent status" })`Idle`,
  attention: msg({ context: "agent status" })`Needs you`,
  completed: msg({ context: "agent status" })`Done`,
  failed: msg({ context: "agent status" })`Failed`,
  stopped: msg({ context: "agent status" })`Stopped`,
  unknown: msg({ context: "agent status" })`Unknown`,
};

const MAIN_ROLE_LABELS: Record<ThreadMainRole, string | Msg> = {
  lead: msg({ context: "role in a thread graph" })`Lead`,
  coordinator: msg({ context: "role in a thread graph" })`Coordinator`,
  worker: msg({ context: "role in a thread graph" })`Worker`,
};

const SUB_ROLE_LABELS: Record<ThreadSubRole, string | Msg> = {
  plan: msg({ context: "job in a thread graph" })`Plan`,
  implement: msg({ context: "job in a thread graph" })`Implement`,
  test: msg({ context: "job in a thread graph" })`Test`,
  review: msg({ context: "job in a thread graph" })`Review`,
  fix: msg({ context: "job in a thread graph" })`Fix`,
};

/** What a thread without a role is called, from how it came to be. */
const BRANCH_LABELS: Partial<Record<NonNullable<ThreadRelationNode["origin"]>, string | Msg>> = {
  fork: msg({ context: "role in a thread graph" })`Fork`,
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
  if (days > 0) return resolve(msg`${{ days }}d ${{ hours }}h`);
  if (hours > 0) return resolve(msg`${{ hours }}h ${{ minutes }}m`);
  return minutes > 0
    ? resolve(msg`${{ minutes }}m`)
    : resolve(msg({ context: "elapsed time" })`under 1m`);
}
