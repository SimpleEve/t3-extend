import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthOrchestrationReadScope, EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, MessageId, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const THREAD_RELATION_GRAPH_WS_METHODS = {
  subscribe: "orchestration.subscribeThreadRelationGraph",
  messages: "orchestration.getThreadRelationMessages",
} as const;

/** The most threads one graph holds; the rest are left out and the graph says so. */
export const THREAD_RELATION_GRAPH_MAX_NODES = 1000;
export const THREAD_RELATION_PROMPT_HEAD_MAX_CHARS = 160;
export const THREAD_RELATION_PROMPT_HEAD_MAX_LINES = 6;
export const THREAD_RELATION_MESSAGES_DEFAULT_LIMIT = 100;
export const THREAD_RELATION_MESSAGES_MAX_LIMIT = 200;
export const THREAD_RELATION_MESSAGE_PREVIEW_MAX_CHARS = 280;

/**
 * `idle` also covers a thread waiting on other work. `stopped` ended without a result.
 * `unknown` is a thread in another environment this server holds no state for.
 */
export const ThreadRelationNodeStatus = Schema.Literals([
  "running",
  "idle",
  "attention",
  "completed",
  "failed",
  "stopped",
  "unknown",
]);
export type ThreadRelationNodeStatus = typeof ThreadRelationNodeStatus.Type;

/** How a node joined the tree. Null on a root that nothing here launched. */
export const ThreadRelationNodeOrigin = Schema.Literals([
  "subagent",
  "fork",
  "side-chat",
  "launched",
  "workflow",
  "remote",
]);
export type ThreadRelationNodeOrigin = typeof ThreadRelationNodeOrigin.Type;

export const ThreadRelationNode = Schema.Struct({
  threadId: ThreadId,
  environmentId: EnvironmentId,
  /** Null for a thread in another environment whose title this server never saw. */
  title: Schema.NullOr(Schema.String),
  /** The linked environment's name as recorded with the task, for a node there. */
  environmentLabel: Schema.optional(Schema.String),
  driver: Schema.NullOr(ProviderDriverKind),
  model: Schema.NullOr(Schema.String),
  status: ThreadRelationNodeStatus,
  createdAt: Schema.NullOr(Schema.DateTimeUtc),
  /** The start of the work `status` describes: the current or latest turn, or the whole task. */
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  endedAt: Schema.NullOr(Schema.DateTimeUtc),
  /** The start of the thread's first prompt, bounded. */
  promptHead: Schema.NullOr(Schema.String),
  /** The `eo-*` skill the prompt names, sent only when `promptHead` stops short of it. */
  promptSkill: Schema.optional(Schema.String),
  /** A deleted thread, kept because threads that are still here hang under it. */
  deleted: Schema.optional(Schema.Boolean),
  origin: Schema.NullOr(ThreadRelationNodeOrigin),
});
export type ThreadRelationNode = typeof ThreadRelationNode.Type;

/**
 * Every node but the root has exactly one `spawn`, `fork` or `launch` edge into it. A
 * `message` edge counts what `from`'s agent sent to `to`; the bodies are read separately.
 */
export const ThreadRelationEdge = Schema.Struct({
  kind: Schema.Literals(["spawn", "fork", "launch", "message"]),
  from: ThreadId,
  to: ThreadId,
  count: Schema.optional(NonNegativeInt),
  lastAt: Schema.optional(Schema.DateTimeUtc),
  /** Guessed from the first message's sender, for threads launched before launches were recorded. */
  inferred: Schema.optional(Schema.Boolean),
});
export type ThreadRelationEdge = typeof ThreadRelationEdge.Type;

export const ThreadRelationEdgeRef = Schema.Struct({
  kind: ThreadRelationEdge.fields.kind,
  from: ThreadId,
  to: ThreadId,
});
export type ThreadRelationEdgeRef = typeof ThreadRelationEdgeRef.Type;

export const ThreadRelationGraph = Schema.Struct({
  rootThreadId: ThreadId,
  nodes: Schema.Array(ThreadRelationNode),
  edges: Schema.Array(ThreadRelationEdge),
  generatedAt: Schema.DateTimeUtc,
  /** More threads belong to this tree than the graph holds. */
  truncated: Schema.optional(Schema.Boolean),
});
export type ThreadRelationGraph = typeof ThreadRelationGraph.Type;

/** The first item is a `snapshot`; later ones carry only what changed. */
export const ThreadRelationGraphStreamItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("snapshot"), graph: ThreadRelationGraph }),
  Schema.Struct({
    kind: Schema.Literal("delta"),
    generatedAt: Schema.DateTimeUtc,
    nodes: Schema.Array(ThreadRelationNode),
    removedThreadIds: Schema.Array(ThreadId),
    edges: Schema.Array(ThreadRelationEdge),
    removedEdges: Schema.Array(ThreadRelationEdgeRef),
    truncated: Schema.optional(Schema.Boolean),
  }),
]);
export type ThreadRelationGraphStreamItem = typeof ThreadRelationGraphStreamItem.Type;

export const ThreadRelationGraphInput = Schema.Struct({ threadId: ThreadId });
export type ThreadRelationGraphInput = typeof ThreadRelationGraphInput.Type;

export const ThreadRelationMessagesInput = Schema.Struct({
  a: ThreadId,
  b: ThreadId,
  limit: Schema.optional(NonNegativeInt),
});
export type ThreadRelationMessagesInput = typeof ThreadRelationMessagesInput.Type;

export const ThreadRelationMessage = Schema.Struct({
  messageId: MessageId,
  /** The thread that received it, where the message is shown. */
  threadId: ThreadId,
  senderThreadId: ThreadId,
  createdAt: Schema.DateTimeUtc,
  preview: Schema.String,
  /**
   * The message that started the receiving thread's work: the one its launch carried, or, for a
   * thread with no recorded launch, the first it got.
   */
  opening: Schema.optional(Schema.Boolean),
});
export type ThreadRelationMessage = typeof ThreadRelationMessage.Type;

export const ThreadRelationMessagesResult = Schema.Struct({
  /** Oldest first: the newest `limit` messages between the two threads. */
  messages: Schema.Array(ThreadRelationMessage),
  hasEarlier: Schema.Boolean,
});
export type ThreadRelationMessagesResult = typeof ThreadRelationMessagesResult.Type;

export class ThreadRelationGraphError extends Schema.TaggedError<ThreadRelationGraphError>()(
  "ThreadRelationGraphError",
  {
    threadId: ThreadId,
    reason: Schema.Literals(["not_found", "read_failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "not_found"
      ? "This thread is no longer here."
      : "Could not load the thread graph.";
  }
}

const WsThreadRelationGraphSubscribeRpc = Rpc.make(THREAD_RELATION_GRAPH_WS_METHODS.subscribe, {
  payload: ThreadRelationGraphInput,
  success: ThreadRelationGraphStreamItem,
  error: Schema.Union([ThreadRelationGraphError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsThreadRelationMessagesRpc = Rpc.make(THREAD_RELATION_GRAPH_WS_METHODS.messages, {
  payload: ThreadRelationMessagesInput,
  success: ThreadRelationMessagesResult,
  error: Schema.Union([ThreadRelationGraphError, EnvironmentAuthorizationError]),
});

export const FORK_THREAD_RELATION_GRAPH_RPCS = [
  WsThreadRelationGraphSubscribeRpc,
  WsThreadRelationMessagesRpc,
] as const;

export const FORK_THREAD_RELATION_GRAPH_READ_RPC_SCOPES = {
  [THREAD_RELATION_GRAPH_WS_METHODS.subscribe]: AuthOrchestrationReadScope,
  [THREAD_RELATION_GRAPH_WS_METHODS.messages]: AuthOrchestrationReadScope,
} as const;
