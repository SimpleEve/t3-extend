import { EnvironmentId, ThreadId, type ThreadRelationNode } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { applyThreadRelationGraphItem } from "./threadRelationGraph.ts";

const generatedAt = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");
const node = (name: string, status: ThreadRelationNode["status"]): ThreadRelationNode => ({
  threadId: ThreadId.make(name),
  environmentId: EnvironmentId.make("here"),
  title: name,
  driver: null,
  model: null,
  status,
  createdAt: null,
  startedAt: null,
  endedAt: null,
  promptHead: null,
  origin: null,
});
const edge = (from: string, to: string, count?: number) => ({
  kind: count === undefined ? ("spawn" as const) : ("message" as const),
  from: ThreadId.make(from),
  to: ThreadId.make(to),
  ...(count === undefined ? {} : { count }),
});
const delta = {
  kind: "delta" as const,
  generatedAt,
  nodes: [],
  removedThreadIds: [],
  edges: [],
  removedEdges: [],
};

describe("applyThreadRelationGraphItem", () => {
  it("replaces changed rows in place, appends new ones and drops removed ones", () => {
    const snapshot = applyThreadRelationGraphItem(null, {
      kind: "snapshot",
      graph: {
        rootThreadId: ThreadId.make("root"),
        nodes: [node("root", "running"), node("a", "running"), node("b", "idle")],
        edges: [edge("root", "a"), edge("root", "b"), edge("a", "root", 1)],
        generatedAt,
      },
    })!;
    const next = applyThreadRelationGraphItem(snapshot, {
      ...delta,
      nodes: [node("a", "completed"), node("c", "running")],
      removedThreadIds: [ThreadId.make("b")],
      edges: [edge("root", "c"), edge("a", "root", 2)],
      removedEdges: [edge("root", "b")],
    })!;
    expect(next.nodes.map((row) => [row.threadId, row.status])).toEqual([
      ["root", "running"],
      ["a", "completed"],
      ["c", "running"],
    ]);
    expect(next.edges).toEqual([edge("root", "a"), edge("a", "root", 2), edge("root", "c")]);
    // Rows that did not change keep their identity, so their rows need not render again.
    expect(next.nodes[0]).toBe(snapshot.nodes[0]);
    expect(applyThreadRelationGraphItem(next, delta)!.nodes).toBe(next.nodes);
  });

  it("waits for a snapshot before applying changes", () => {
    expect(applyThreadRelationGraphItem(null, delta)).toBeNull();
  });
});
