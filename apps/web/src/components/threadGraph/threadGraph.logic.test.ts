// fork: thread graph
import {
  EnvironmentId,
  ThreadId,
  type ThreadRelationEdge,
  type ThreadRelationGraph,
  type ThreadRelationNode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadGraphTree,
  COMMS_NODE_HEIGHT,
  drawThreadCommsLines,
  layoutThreadComms,
  splitElapsed,
  threadCommsStrokeWidth,
  threadGraphElapsedMs,
  threadGraphRows,
  threadMessagePairs,
} from "./threadGraph.logic";

const NOW = Date.UTC(2026, 10, 30, 12);
const at = (minutesAgo: number) => DateTime.makeUnsafe(NOW - minutesAgo * 60_000);

const node = (id: string, extra: Partial<ThreadRelationNode> = {}): ThreadRelationNode => ({
  threadId: ThreadId.make(id),
  environmentId: EnvironmentId.make("local"),
  title: id,
  driver: null,
  model: null,
  status: "idle",
  createdAt: at(10),
  startedAt: null,
  endedAt: null,
  promptHead: null,
  origin: null,
  ...extra,
});

const edge = (
  kind: ThreadRelationEdge["kind"],
  from: string,
  to: string,
  extra: Partial<ThreadRelationEdge> = {},
): ThreadRelationEdge => ({ kind, from: ThreadId.make(from), to: ThreadId.make(to), ...extra });

const graphOf = (
  nodes: ReadonlyArray<ThreadRelationNode>,
  edges: ReadonlyArray<ThreadRelationEdge>,
): ThreadRelationGraph => ({
  rootThreadId: nodes[0]!.threadId,
  nodes,
  edges,
  generatedAt: at(0),
});

const visibleThreads = (
  graph: ThreadRelationGraph,
  current: string,
  overrides: {
    readonly expanded?: ReadonlyArray<readonly [string, boolean]>;
    readonly ended?: ReadonlyArray<readonly [string, boolean]>;
  } = {},
) => {
  const toMap = (entries: ReadonlyArray<readonly [string, boolean]> = []) =>
    new Map(entries.map(([id, value]) => [ThreadId.make(id), value]));
  return threadGraphRows({
    tree: buildThreadGraphTree(graph)!,
    currentThreadId: ThreadId.make(current),
    expandedOverrides: toMap(overrides.expanded),
    endedOverrides: toMap(overrides.ended),
  }).flatMap((row) => (row.type === "thread" ? [row.branch.node.threadId as string] : []));
};

describe("thread graph tree", () => {
  const chain = graphOf(
    ["root", "one", "two", "three", "four"].map((id) => node(id)),
    [
      edge("launch", "root", "one"),
      edge("spawn", "one", "two"),
      edge("spawn", "two", "three"),
      edge("spawn", "three", "four"),
    ],
  );

  it("opens two levels by default, and further only along the current thread's path", () => {
    expect(visibleThreads(chain, "root")).toEqual(["root", "one", "two"]);
    expect(visibleThreads(chain, "four")).toEqual(["root", "one", "two", "three", "four"]);
    expect(visibleThreads(chain, "root", { expanded: [["two", true]] })).toEqual([
      "root",
      "one",
      "two",
      "three",
    ]);
  });

  it("keeps an ended thread visible while work under it is live", () => {
    const graph = graphOf(
      [node("root"), node("done", { status: "completed" }), node("busy", { status: "running" })],
      [edge("launch", "root", "done"), edge("spawn", "done", "busy")],
    );
    expect(visibleThreads(graph, "root")).toEqual(["root", "done", "busy"]);
  });

  it("orders by what needs attention, then by launch time", () => {
    const graph = graphOf(
      [
        node("root"),
        node("idle-old", { createdAt: at(9) }),
        node("idle-new", { createdAt: at(2) }),
        node("running", { status: "running", createdAt: at(1) }),
        node("attention", { status: "attention", createdAt: at(1) }),
        node("failed", { status: "failed", createdAt: at(8) }),
      ],
      ["idle-new", "failed", "running", "idle-old", "attention"].map((id) =>
        edge("spawn", "root", id),
      ),
    );
    expect(visibleThreads(graph, "root", { ended: [["root", true]] })).toEqual([
      "root",
      "attention",
      "running",
      "idle-old",
      "idle-new",
      "failed",
    ]);
  });

  it("draws each level's line down to the last row that hangs from it", () => {
    const graph = graphOf(
      [node("root"), node("a", { model: "m" }), node("a1"), node("b", { model: "m" })],
      [edge("launch", "root", "a"), edge("spawn", "a", "a1"), edge("launch", "root", "b")],
    );
    const guides = threadGraphRows({
      tree: buildThreadGraphTree(graph)!,
      currentThreadId: ThreadId.make("root"),
      expandedOverrides: new Map(),
      endedOverrides: new Map(),
    }).map((row) => [
      row.type === "thread" ? row.branch.node.threadId : row.type,
      row.trunks,
      row.continues,
    ]);
    expect(guides).toEqual([
      ["root", [], false],
      // The shared-model header: the root's line passes it on the way to the first child.
      ["model", [1], false],
      ["a", [], true],
      ["a1", [1], false],
      ["b", [], false],
    ]);
  });

  it("stops at a cycle instead of recursing", () => {
    const graph = graphOf(
      [node("root"), node("child")],
      [edge("launch", "root", "child"), edge("launch", "child", "root")],
    );
    expect(visibleThreads(graph, "child")).toEqual(["root", "child"]);
  });
});

describe("thread graph elapsed time", () => {
  it("counts while running, freezes once ended, and is absent otherwise", () => {
    expect(threadGraphElapsedMs(node("a", { status: "running", startedAt: at(125) }), NOW)).toBe(
      125 * 60_000,
    );
    expect(
      threadGraphElapsedMs(
        node("a", { status: "completed", startedAt: at(60), endedAt: at(48) }),
        NOW,
      ),
    ).toBe(12 * 60_000);
    expect(threadGraphElapsedMs(node("a", { startedAt: at(5) }), NOW)).toBeNull();
    expect(threadGraphElapsedMs(node("a", { status: "running" }), NOW)).toBeNull();
    expect(splitElapsed(26 * 3_600_000 + 5 * 60_000)).toEqual({ days: 1, hours: 2, minutes: 5 });
  });
});

describe("thread graph messages", () => {
  const nodes = [node("root"), node("b"), node("c"), node("b1"), node("quiet")];
  const edges = [
    edge("launch", "root", "b"),
    edge("launch", "root", "c"),
    edge("spawn", "b", "b1"),
    edge("spawn", "b", "quiet"),
    edge("message", "c", "root", { count: 2, lastAt: at(5) }),
    edge("message", "root", "c", { count: 1, lastAt: at(1) }),
    edge("message", "b1", "root", { count: 9, lastAt: at(3) }),
    edge("message", "b", "c", { count: 1, lastAt: at(4) }),
  ];
  const graph = graphOf(nodes, edges);

  it("joins both directions into one pair, busiest first", () => {
    expect(threadMessagePairs(graph).map((pair) => [pair.a, pair.b, pair.count])).toEqual([
      ["b1", "root", 9],
      ["c", "root", 3],
      ["b", "c", 1],
    ]);
    expect(threadMessagePairs(graph)[1]!.lastAt).toBe(NOW - 60_000);
  });

  it("places talking threads by tree level without overlap, at any width", () => {
    const tree = buildThreadGraphTree(graph)!;
    const pairs = threadMessagePairs(graph);
    for (const width of [200, 320, 720]) {
      const layout = layoutThreadComms(tree, pairs, width);
      const boxes = new Map(layout.boxes.map((box) => [box.threadId as string, box]));
      expect([...boxes.keys()].toSorted()).toEqual(["b", "b1", "c", "root"]);
      expect(boxes.get("root")!.y).toBeLessThan(boxes.get("b")!.y);
      expect(boxes.get("c")!.y).toBeLessThan(boxes.get("b1")!.y);
      for (const box of layout.boxes) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + layout.nodeWidth).toBeLessThanOrEqual(layout.width);
        expect(box.y + COMMS_NODE_HEIGHT).toBeLessThanOrEqual(layout.height);
        for (const other of layout.boxes) {
          if (other === box || other.y !== box.y) continue;
          expect(Math.abs(other.x - box.x)).toBeGreaterThanOrEqual(layout.nodeWidth);
        }
      }
    }
  });

  it("slides counts apart where lines cross", () => {
    // Two crossing diagonals share their midpoint.
    const crossing = graphOf(
      [node("root"), node("l"), node("r"), node("l1"), node("r1")],
      [
        edge("launch", "root", "l"),
        edge("launch", "root", "r"),
        edge("spawn", "l", "l1"),
        edge("spawn", "r", "r1"),
        edge("message", "l", "r1", { count: 1 }),
        edge("message", "r", "l1", { count: 1 }),
      ],
    );
    const pairs = threadMessagePairs(crossing);
    const layout = layoutThreadComms(buildThreadGraphTree(crossing)!, pairs, 320);
    const [first, second] = drawThreadCommsLines(layout, pairs);
    expect(
      Math.abs(first!.label.x - second!.label.x) >= 28 ||
        Math.abs(first!.label.y - second!.label.y) >= 20,
    ).toBe(true);
  });

  it("widens a line with its count, up to a limit", () => {
    expect([1, 2, 8, 10_000].map(threadCommsStrokeWidth)).toEqual([1, 2, 4, 6]);
  });
});
