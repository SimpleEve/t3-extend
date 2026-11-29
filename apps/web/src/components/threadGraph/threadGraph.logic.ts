// fork: thread graph. How the tree and the message view arrange the graph the server sends.
import type {
  ThreadId,
  ThreadRelationEdge,
  ThreadRelationGraph,
  ThreadRelationNode,
  ThreadRelationNodeStatus,
} from "@t3tools/contracts";
import { isStructuralThreadEdge } from "@t3tools/shared/threadRoles";
import * as DateTime from "effect/DateTime";

export interface ThreadGraphTreeNode {
  readonly node: ThreadRelationNode;
  readonly children: ReadonlyArray<ThreadGraphTreeNode>;
  /** The link to the parent was guessed from the first message's sender. */
  readonly inferred: boolean;
  /** This thread, or one under it, has not ended. */
  readonly live: boolean;
}

export const isEndedThreadStatus = (status: ThreadRelationNodeStatus) =>
  status === "completed" || status === "failed" || status === "stopped";

/** Live rows by what they ask of the user, then the order they were launched in. */
const STATUS_ORDER: Record<ThreadRelationNodeStatus, number> = {
  attention: 0,
  running: 1,
  idle: 2,
  unknown: 3,
  failed: 4,
  stopped: 4,
  completed: 4,
};

const createdMillis = (node: ThreadRelationNode) =>
  node.createdAt === null ? Number.POSITIVE_INFINITY : DateTime.toEpochMillis(node.createdAt);

export function buildThreadGraphTree(graph: ThreadRelationGraph): ThreadGraphTreeNode | null {
  const nodes = new Map(graph.nodes.map((node) => [node.threadId, node]));
  const childEdges = new Map<ThreadId, Array<ThreadRelationEdge>>();
  for (const edge of graph.edges) {
    if (!isStructuralThreadEdge(edge)) continue;
    const siblings = childEdges.get(edge.from);
    if (siblings) siblings.push(edge);
    else childEdges.set(edge.from, [edge]);
  }
  const visited = new Set<ThreadId>();
  const grow = (threadId: ThreadId, inferred: boolean): ThreadGraphTreeNode | null => {
    const node = nodes.get(threadId);
    if (node === undefined || visited.has(threadId)) return null;
    visited.add(threadId);
    const children = (childEdges.get(threadId) ?? [])
      .flatMap((edge) => grow(edge.to, edge.inferred === true) ?? [])
      .toSorted(
        (left, right) =>
          STATUS_ORDER[left.node.status] - STATUS_ORDER[right.node.status] ||
          createdMillis(left.node) - createdMillis(right.node) ||
          left.node.threadId.localeCompare(right.node.threadId),
      );
    return {
      node,
      children,
      inferred,
      live: !isEndedThreadStatus(node.status) || children.some((child) => child.live),
    };
  };
  return grow(graph.rootThreadId, false);
}

/** The threads from the root down to `threadId`'s parent. */
function threadGraphAncestors(
  tree: ThreadGraphTreeNode,
  threadId: ThreadId,
): ReadonlySet<ThreadId> {
  const find = (branch: ThreadGraphTreeNode): ReadonlyArray<ThreadId> | null => {
    if (branch.node.threadId === threadId) return [];
    for (const child of branch.children) {
      const path = find(child);
      if (path !== null) return [branch.node.threadId, ...path];
    }
    return null;
  };
  return new Set(find(tree) ?? []);
}

/** One model for a group of two or more, which then states it once. */
function sharedChildModel(children: ReadonlyArray<ThreadGraphTreeNode>): string | null {
  const first = children[0]?.node.model ?? null;
  return children.length > 1 && children.every((child) => child.node.model === first)
    ? first
    : null;
}

export type ThreadGraphRow =
  | {
      readonly type: "thread";
      readonly depth: number;
      readonly branch: ThreadGraphTreeNode;
      /** Null for a row with nothing under it. */
      readonly expanded: boolean | null;
      /** False where the group's header already names the model. */
      readonly showModel: boolean;
    }
  | {
      readonly type: "model";
      readonly depth: number;
      readonly parentId: ThreadId;
      readonly count: number;
      readonly model: string;
    }
  | {
      readonly type: "ended";
      readonly depth: number;
      readonly parentId: ThreadId;
      readonly count: number;
      readonly failed: number;
      readonly open: boolean;
    };

/** Levels open until the user says otherwise: the root and its children show theirs. */
const DEFAULT_OPEN_DEPTH = 2;

/**
 * The visible rows, top to bottom. Under each open thread its live children come first; the
 * rest wait behind an "ended" row, which starts open only to keep the current thread in view.
 */
export function threadGraphRows(input: {
  readonly tree: ThreadGraphTreeNode;
  readonly currentThreadId: ThreadId;
  readonly expandedOverrides: ReadonlyMap<ThreadId, boolean>;
  readonly endedOverrides: ReadonlyMap<ThreadId, boolean>;
}): ReadonlyArray<ThreadGraphRow> {
  const ancestors = threadGraphAncestors(input.tree, input.currentThreadId);
  const rows: Array<ThreadGraphRow> = [];
  const visit = (branch: ThreadGraphTreeNode, depth: number, showModel: boolean) => {
    const id = branch.node.threadId;
    const expanded =
      branch.children.length === 0
        ? null
        : (input.expandedOverrides.get(id) ?? (depth < DEFAULT_OPEN_DEPTH || ancestors.has(id)));
    rows.push({ type: "thread", depth, branch, expanded, showModel });
    if (expanded !== true) return;
    const model = sharedChildModel(branch.children);
    if (model !== null) {
      rows.push({
        type: "model",
        depth: depth + 1,
        parentId: id,
        count: branch.children.length,
        model,
      });
    }
    for (const child of branch.children) {
      if (child.live) visit(child, depth + 1, model === null);
    }
    const ended = branch.children.filter((child) => !child.live);
    if (ended.length === 0) return;
    const holdsCurrent = ended.some(
      (child) =>
        child.node.threadId === input.currentThreadId || ancestors.has(child.node.threadId),
    );
    const open = input.endedOverrides.get(id) ?? holdsCurrent;
    rows.push({
      type: "ended",
      depth: depth + 1,
      parentId: id,
      count: ended.length,
      failed: ended.filter((child) => child.node.status === "failed").length,
      open,
    });
    if (open) {
      for (const child of ended) visit(child, depth + 1, model === null);
    }
  };
  visit(input.tree, 0, true);
  return rows;
}

/**
 * How long the work a row describes has taken: still counting while the thread runs or waits
 * on the user, fixed once it stopped. Null when the times are not known.
 */
export function threadGraphElapsedMs(node: ThreadRelationNode, nowMs: number): number | null {
  if (node.startedAt === null) return null;
  const startedAt = DateTime.toEpochMillis(node.startedAt);
  if (node.endedAt !== null) return Math.max(0, DateTime.toEpochMillis(node.endedAt) - startedAt);
  return node.status === "running" || node.status === "attention"
    ? Math.max(0, nowMs - startedAt)
    : null;
}

/** Whole units only: the clock that drives it ticks once a minute. */
export function splitElapsed(elapsedMs: number) {
  const minutes = Math.floor(elapsedMs / 60_000);
  const hours = Math.floor(minutes / 60);
  return { days: Math.floor(hours / 24), hours: hours % 24, minutes: minutes % 60 };
}
