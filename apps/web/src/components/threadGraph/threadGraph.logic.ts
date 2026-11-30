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

type ThreadGraphRowContent =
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
      /** One of the group, which says whose model it is. */
      readonly node: ThreadRelationNode;
    }
  | {
      readonly type: "ended";
      readonly depth: number;
      readonly parentId: ThreadId;
      readonly count: number;
      readonly failed: number;
      readonly open: boolean;
    };

/** The vertical lines a row draws. Level n joins the rows at depth n to their parent. */
interface ThreadGraphGuides {
  /** Levels whose line runs through the whole row. */
  readonly trunks: ReadonlyArray<number>;
  /** The row's own line goes on below it, to a later sibling. */
  readonly continues: boolean;
}

export type ThreadGraphRow = ThreadGraphRowContent & ThreadGraphGuides;

/** Read bottom up: a level has a line wherever a row of that depth is still to come. */
function withGuides(rows: ReadonlyArray<ThreadGraphRowContent>): ReadonlyArray<ThreadGraphRow> {
  const pending = new Set<number>();
  return rows
    .toReversed()
    .map((row): ThreadGraphRow => {
      // A model header sits between a parent and its children, without a branch of its own.
      const header = row.type === "model";
      const trunks = [...pending]
        .filter((level) => level > 0 && (header ? level <= row.depth : level < row.depth))
        .toSorted((left, right) => left - right);
      const continues = !header && pending.has(row.depth);
      if (!header) {
        for (const level of pending) if (level > row.depth) pending.delete(level);
        pending.add(row.depth);
      }
      return { ...row, trunks, continues };
    })
    .toReversed();
}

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
  const rows: Array<ThreadGraphRowContent> = [];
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
        node: branch.children[0]!.node,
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
  return withGuides(rows);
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

/** The messages between two threads, both directions, drawn as one line. */
export interface ThreadMessagePair {
  readonly a: ThreadId;
  readonly b: ThreadId;
  readonly count: number;
  readonly lastAt: number;
}

export const threadPairKey = (pair: Pick<ThreadMessagePair, "a" | "b">) => `${pair.a}\n${pair.b}`;

export function threadMessagePairs(
  graph: Pick<ThreadRelationGraph, "edges">,
): ReadonlyArray<ThreadMessagePair> {
  const pairs = new Map<string, ThreadMessagePair>();
  for (const edge of graph.edges) {
    if (edge.kind !== "message") continue;
    const [a, b] = edge.from < edge.to ? [edge.from, edge.to] : [edge.to, edge.from];
    const key = threadPairKey({ a, b });
    const pair = pairs.get(key);
    pairs.set(key, {
      a,
      b,
      count: (pair?.count ?? 0) + (edge.count ?? 1),
      lastAt: Math.max(
        pair?.lastAt ?? 0,
        edge.lastAt === undefined ? 0 : DateTime.toEpochMillis(edge.lastAt),
      ),
    });
  }
  return [...pairs.values()].toSorted(
    (left, right) => right.count - left.count || right.lastAt - left.lastAt,
  );
}

export const COMMS_NODE_HEIGHT = 28;
const COMMS_NODE_MAX_WIDTH = 144;
const COMMS_NODE_MIN_WIDTH = 92;
const COMMS_COLUMN_GAP = 12;
/** Room between two lines of one level, and the wider gap that separates levels. */
const COMMS_WRAP_GAP = 28;
const COMMS_LEVEL_GAP = 56;
const COMMS_PADDING = 12;
/** How far a line between two threads on one line of the layout bows below them. */
const COMMS_SIDE_BOW = 30;

export interface ThreadCommsBox {
  readonly threadId: ThreadId;
  readonly x: number;
  readonly y: number;
}

export interface ThreadCommsLayout {
  readonly width: number;
  readonly height: number;
  readonly nodeWidth: number;
  readonly boxes: ReadonlyArray<ThreadCommsBox>;
}

/**
 * A fixed layout, computed once per graph and width: threads that messaged someone, one band
 * per tree level, in tree order so children sit near their parents. A full band wraps.
 */
export function layoutThreadComms(
  tree: ThreadGraphTreeNode,
  pairs: ReadonlyArray<ThreadMessagePair>,
  availableWidth: number,
): ThreadCommsLayout {
  const talking = new Set(pairs.flatMap((pair) => [pair.a, pair.b]));
  const levels: Array<Array<ThreadId>> = [];
  const walk = (branch: ThreadGraphTreeNode, depth: number) => {
    if (talking.has(branch.node.threadId)) (levels[depth] ??= []).push(branch.node.threadId);
    for (const child of branch.children) walk(child, depth + 1);
  };
  walk(tree, 0);
  const bands = levels.filter((level) => level !== undefined);
  const inner = Math.max(availableWidth - COMMS_PADDING * 2, COMMS_NODE_MIN_WIDTH);
  const widest = Math.max(1, ...bands.map((band) => band.length));
  const columns = Math.max(
    1,
    Math.min(
      widest,
      Math.floor((inner + COMMS_COLUMN_GAP) / (COMMS_NODE_MIN_WIDTH + COMMS_COLUMN_GAP)),
    ),
  );
  const nodeWidth = Math.min(
    COMMS_NODE_MAX_WIDTH,
    (inner - COMMS_COLUMN_GAP * (columns - 1)) / columns,
  );
  const width = Math.max(availableWidth, nodeWidth + COMMS_PADDING * 2);
  const boxes: Array<ThreadCommsBox> = [];
  let y = COMMS_PADDING;
  for (const [bandIndex, band] of bands.entries()) {
    for (let start = 0; start < band.length; start += columns) {
      const line = band.slice(start, start + columns);
      const lineWidth = line.length * nodeWidth + (line.length - 1) * COMMS_COLUMN_GAP;
      const left = (width - lineWidth) / 2;
      for (const [index, threadId] of line.entries()) {
        boxes.push({ threadId, x: left + index * (nodeWidth + COMMS_COLUMN_GAP), y });
      }
      const wraps = start + columns < band.length;
      y +=
        COMMS_NODE_HEIGHT +
        (wraps ? COMMS_WRAP_GAP : bandIndex < bands.length - 1 ? COMMS_LEVEL_GAP : 0);
    }
  }
  return { width, height: y + COMMS_SIDE_BOW + COMMS_PADDING, nodeWidth, boxes };
}

/**
 * A curve between two boxes. Boxes on one line connect under their bottom edges; the others
 * from the upper box's bottom to the lower box's top.
 */
function threadCommsCurve(from: ThreadCommsBox, to: ThreadCommsBox, nodeWidth: number) {
  const [upper, lower] = from.y <= to.y ? [from, to] : [to, from];
  const x1 = upper.x + nodeWidth / 2;
  const x2 = lower.x + nodeWidth / 2;
  const sideBySide = upper.y === lower.y;
  const y1 = upper.y + COMMS_NODE_HEIGHT;
  const y2 = sideBySide ? y1 : lower.y;
  const bend = sideBySide ? COMMS_SIDE_BOW : (y2 - y1) / 2;
  const c1 = { x: x1, y: y1 + bend };
  const c2 = { x: x2, y: sideBySide ? y2 + bend : y2 - bend };
  const pointAt = (t: number) => {
    const s = 1 - t;
    const mix = (a: number, b: number, c: number, d: number) =>
      s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
    return { x: mix(x1, c1.x, c2.x, x2), y: mix(y1, c1.y, c2.y, y2) };
  };
  return { path: `M ${x1} ${y1} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${x2} ${y2}`, pointAt };
}

/** Where along its line a count may sit, best first. */
const COMMS_LABEL_STOPS = [0.5, 0.35, 0.65, 0.22, 0.78];
const COMMS_LABEL_WIDTH = 28;
const COMMS_LABEL_HEIGHT = 20;

export interface ThreadCommsLine {
  readonly pair: ThreadMessagePair;
  readonly path: string;
  readonly label: { readonly x: number; readonly y: number };
}

/** One line per pair, with each count slid along its line until it clears the earlier ones. */
export function drawThreadCommsLines(
  layout: ThreadCommsLayout,
  pairs: ReadonlyArray<ThreadMessagePair>,
): ReadonlyArray<ThreadCommsLine> {
  const boxes = new Map(layout.boxes.map((box) => [box.threadId, box]));
  const lines: Array<ThreadCommsLine> = [];
  for (const pair of pairs) {
    const from = boxes.get(pair.a);
    const to = boxes.get(pair.b);
    if (from === undefined || to === undefined) continue;
    const curve = threadCommsCurve(from, to, layout.nodeWidth);
    const clear = (point: { readonly x: number; readonly y: number }) =>
      lines.every(
        (line) =>
          Math.abs(line.label.x - point.x) >= COMMS_LABEL_WIDTH ||
          Math.abs(line.label.y - point.y) >= COMMS_LABEL_HEIGHT,
      ) &&
      layout.boxes.every(
        (box) =>
          Math.abs(box.x + layout.nodeWidth / 2 - point.x) >=
            (layout.nodeWidth + COMMS_LABEL_WIDTH / 2) / 2 ||
          Math.abs(box.y + COMMS_NODE_HEIGHT / 2 - point.y) >=
            (COMMS_NODE_HEIGHT + COMMS_LABEL_HEIGHT / 2) / 2,
      );
    const label =
      COMMS_LABEL_STOPS.map(curve.pointAt).find(clear) ?? curve.pointAt(COMMS_LABEL_STOPS[0]!);
    lines.push({ pair, path: curve.path, label });
  }
  return lines;
}

/** Doubling the messages widens the line by the same step, up to a limit. */
export const threadCommsStrokeWidth = (count: number) =>
  Math.min(6, 1 + Math.log2(Math.max(1, count)));
