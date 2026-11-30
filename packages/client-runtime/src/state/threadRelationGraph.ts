// fork: thread graph. The session tree as the server streams it: one snapshot, then changes.
import {
  THREAD_RELATION_GRAPH_WS_METHODS,
  type ThreadRelationEdgeRef,
  type ThreadRelationGraph,
  type ThreadRelationGraphStreamItem,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

const edgeKey = (edge: ThreadRelationEdgeRef) => `${edge.kind}\n${edge.from}\n${edge.to}`;

/** Replaces what changed in place, so rows that did not change keep their identity. */
function applyChanges<T>(
  items: ReadonlyArray<T>,
  changed: ReadonlyArray<T>,
  removed: ReadonlySet<string>,
  key: (item: T) => string,
): ReadonlyArray<T> {
  if (changed.length === 0 && removed.size === 0) return items;
  const pending = new Map(changed.map((item) => [key(item), item]));
  const next = items.flatMap((item) => {
    const itemKey = key(item);
    if (removed.has(itemKey)) return [];
    const replacement = pending.get(itemKey);
    pending.delete(itemKey);
    return [replacement ?? item];
  });
  return [...next, ...pending.values()];
}

/** Null until a snapshot arrives; a delta with nothing under it is dropped. */
export function applyThreadRelationGraphItem(
  graph: ThreadRelationGraph | null,
  item: ThreadRelationGraphStreamItem,
): ThreadRelationGraph | null {
  if (item.kind === "snapshot") return item.graph;
  if (graph === null) return null;
  return {
    rootThreadId: graph.rootThreadId,
    nodes: applyChanges(
      graph.nodes,
      item.nodes,
      new Set<string>(item.removedThreadIds),
      (node) => node.threadId,
    ),
    edges: applyChanges(graph.edges, item.edges, new Set(item.removedEdges.map(edgeKey)), edgeKey),
    generatedAt: item.generatedAt,
    ...(item.truncated === true ? { truncated: true } : {}),
  };
}

export function createThreadRelationGraphAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Streams only while a graph is on screen. A new session sends a new snapshot. */
    graph: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:thread-graph",
      tag: THREAD_RELATION_GRAPH_WS_METHODS.subscribe,
      idleTtlMs: 0,
      transform: (items) =>
        items.pipe(
          Stream.scan(() => null as ThreadRelationGraph | null, applyThreadRelationGraphItem),
          Stream.filter((graph) => graph !== null),
        ),
    }),
    messages: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:thread-graph-messages",
      tag: THREAD_RELATION_GRAPH_WS_METHODS.messages,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
  };
}
