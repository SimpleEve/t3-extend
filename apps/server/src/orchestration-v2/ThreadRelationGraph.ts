// fork: thread graph. One session tree: who spawned, forked or launched whom, and who messaged whom.
import {
  type ApplicationStoredEvent,
  type EnvironmentId,
  MessageId,
  type OrchestrationV2ThreadShell,
  THREAD_RELATION_GRAPH_MAX_NODES,
  THREAD_RELATION_MESSAGE_PREVIEW_MAX_CHARS,
  THREAD_RELATION_MESSAGES_DEFAULT_LIMIT,
  THREAD_RELATION_MESSAGES_MAX_LIMIT,
  THREAD_RELATION_PROMPT_HEAD_MAX_CHARS,
  THREAD_RELATION_PROMPT_HEAD_MAX_LINES,
  ThreadId,
  type ThreadRelationEdge,
  type ThreadRelationGraph as ThreadRelationGraphResult,
  ThreadRelationGraphError,
  type ThreadRelationGraphStreamItem,
  type ThreadRelationMessagesInput,
  type ThreadRelationMessagesResult,
  type ThreadRelationNode,
  type ThreadRelationNodeStatus,
} from "@t3tools/contracts";
import { turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  ensureWorkflowRunStartersTable,
  WORKFLOW_RUN_STARTERS_TABLE,
} from "../workflows/forkWorkflowRunStarters.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** How long a change waits for others before the tree is read again, which bounds the rate. */
export const RebuildDelay = Context.Reference<Duration.Duration>(
  "t3/orchestration-v2/ThreadRelationGraph/RebuildDelay",
  { defaultValue: () => Duration.seconds(1) },
);

// The queries must spell these expressions exactly as the indexes do.
const LAUNCHED_BY_EXPRESSION =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.launchedBy.threadId') END";
const ROOT_EXPRESSION =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END";
const SENDER_EXPRESSION =
  "CASE WHEN json_valid(payload_json) THEN coalesce(json_extract(payload_json, '$.senderThreadId'), json_extract(payload_json, '$.linkedSender.threadId')) END";
const WORKFLOW_RUN_EXPRESSION =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.workflowRun.runId') END";

/**
 * Created after startup rather than by a numbered migration: the fork adds none, because a clash
 * with an upstream id breaks the next sync. The queries never name them, so they work, more slowly,
 * until the indexes exist. The message index tests `role` first, so streaming assistant writes
 * never parse their payload for it.
 */
const INDEXES = [
  `CREATE INDEX IF NOT EXISTS fork_thread_relation_launched_by_idx
   ON orchestration_v2_projection_threads(${LAUNCHED_BY_EXPRESSION})`,
  `CREATE INDEX IF NOT EXISTS fork_thread_relation_message_sender_idx
   ON orchestration_v2_projection_messages(${SENDER_EXPRESSION}, thread_id, created_at)
   WHERE role = 'user' AND ${SENDER_EXPRESSION} IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS fork_thread_relation_workflow_run_idx
   ON orchestration_v2_projection_threads(${WORKFLOW_RUN_EXPRESSION})
   WHERE ${WORKFLOW_RUN_EXPRESSION} IS NOT NULL`,
];

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

interface ThreadRow {
  readonly thread_id: string;
  readonly parent_thread_id: string | null;
  readonly relationship: string | null;
  readonly root_thread_id: string | null;
  readonly launched_by_thread_id: string | null;
  readonly launched_by_environment_id: string | null;
  readonly delegated_from_thread_id: string | null;
  readonly delegated_from_environment_id: string | null;
  readonly delegated_from_title: string | null;
  readonly created_by: string | null;
  readonly creation_source: string | null;
  readonly workflow_run_id: string | null;
  readonly workflow_environment_id: string | null;
  readonly created_at: string;
}

interface SubagentRow {
  readonly parent_thread_id: string;
  readonly status: string | null;
  readonly child_thread_id: string | null;
  readonly remote_environment_id: string | null;
  readonly remote_thread_id: string | null;
  readonly remote_label: string | null;
  readonly remote_title: string | null;
  readonly title: string | null;
  readonly prompt: string | null;
  readonly model: string | null;
  readonly executed_model: string | null;
  readonly is_workflow: number;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly updated_at: string;
}

/** The thread one hop up, as this environment knows it. */
type ParentLink =
  | {
      readonly where: "here";
      readonly threadId: string;
      readonly kind: "spawn" | "fork" | "launch";
      readonly inferred?: true;
    }
  | {
      readonly where: "elsewhere";
      readonly environmentId: string;
      readonly threadId: string;
      readonly kind: "spawn" | "launch";
      readonly title: string | null;
    };

/**
 * One parent per thread, most certain first: its lineage, the environment that delegated it, the
 * recorded launcher, the thread that started the workflow run it is a step of, then, for agent
 * launches made before launchers were recorded, the sender of its first message.
 */
function parentLink(
  row: ThreadRow,
  here: EnvironmentId,
  firstSender: string | undefined,
  runStarter: string | undefined,
): ParentLink | null {
  if (row.relationship !== null && row.parent_thread_id !== null) {
    return {
      where: "here",
      threadId: row.parent_thread_id,
      kind: row.relationship === "fork" ? "fork" : "spawn",
    };
  }
  if (row.delegated_from_thread_id !== null && row.delegated_from_environment_id !== null) {
    return row.delegated_from_environment_id === here
      ? { where: "here", threadId: row.delegated_from_thread_id, kind: "spawn" }
      : {
          where: "elsewhere",
          environmentId: row.delegated_from_environment_id,
          threadId: row.delegated_from_thread_id,
          kind: "spawn",
          title: row.delegated_from_title,
        };
  }
  if (row.launched_by_thread_id !== null) {
    return row.launched_by_environment_id === null || row.launched_by_environment_id === here
      ? { where: "here", threadId: row.launched_by_thread_id, kind: "launch" }
      : {
          where: "elsewhere",
          environmentId: row.launched_by_environment_id,
          threadId: row.launched_by_thread_id,
          kind: "launch",
          title: null,
        };
  }
  if (runStarter !== undefined && runStarter !== row.thread_id) {
    return { where: "here", threadId: runStarter, kind: "spawn" };
  }
  return isInferableLaunch(row) && firstSender !== undefined && firstSender !== row.thread_id
    ? { where: "here", threadId: firstSender, kind: "launch", inferred: true }
    : null;
}

/** Agent tools launched it, and nothing else says who did. */
const isInferableLaunch = (row: ThreadRow) =>
  row.relationship === null &&
  row.launched_by_thread_id === null &&
  row.delegated_from_thread_id === null &&
  row.workflow_run_id === null &&
  row.created_by === "agent" &&
  row.creation_source === "mcp";

/** A launcher exists before what it launches, which also keeps guessed links from forming loops. */
const createdNoLater = (parent: ThreadRow, child: ThreadRow) =>
  parent.created_at <= child.created_at;

function boundPromptHead(text: string | null): string | null {
  if (text === null) return null;
  const lines = text.trim().split("\n").slice(0, THREAD_RELATION_PROMPT_HEAD_MAX_LINES);
  const head = lines.join("\n").slice(0, THREAD_RELATION_PROMPT_HEAD_MAX_CHARS).trimEnd();
  return head.length === 0 ? null : head;
}

/** The message's first two non-blank lines. */
function messagePreview(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 2)
    .join("\n")
    .slice(0, THREAD_RELATION_MESSAGE_PREVIEW_MAX_CHARS);
}

const parseDate = (value: string | null): DateTime.Utc | null =>
  value === null ? null : Option.getOrNull(DateTime.make(value));

function taskStatus(status: string | null): ThreadRelationNodeStatus {
  switch (status) {
    case "pending":
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    default:
      return "idle";
  }
}

/**
 * The shell says what a thread is doing now. A subagent at rest takes its task's outcome, since
 * a provider-native child has no turns of its own.
 */
function threadStatus(
  shell: OrchestrationV2ThreadShell,
  task: SubagentRow | undefined,
): ThreadRelationNodeStatus {
  if (shell.pendingRuntimeRequest !== null) return "attention";
  const activity = shell.activityRunStatus ?? null;
  const isWorking =
    activity === "preparing" ||
    activity === "starting" ||
    activity === "running" ||
    shell.status === "queued" ||
    shell.status === "preparing" ||
    shell.status === "starting" ||
    shell.status === "running";
  if (isWorking) return shell.blockedOnThreadWait === true ? "idle" : "running";
  if (task !== undefined) return taskStatus(task.status);
  if (shell.status === "failed") return "failed";
  return shell.settledOverride === "settled" || shell.archivedAt !== null ? "completed" : "idle";
}

function threadTimes(
  shell: OrchestrationV2ThreadShell,
  task: SubagentRow | undefined,
  status: ThreadRelationNodeStatus,
): Pick<ThreadRelationNode, "startedAt" | "endedAt"> {
  if (status === "running" || status === "attention") {
    return {
      startedAt:
        shell.activityRunStartedAt ??
        shell.latestRunStartedAt ??
        parseDate(task?.started_at ?? null) ??
        shell.createdAt,
      endedAt: null,
    };
  }
  if (task !== undefined) {
    return { startedAt: parseDate(task.started_at), endedAt: parseDate(task.completed_at) };
  }
  return {
    startedAt: shell.latestRunStartedAt ?? null,
    endedAt: shell.latestRunCompletedAt ?? null,
  };
}

const edgeKey = (edge: Pick<ThreadRelationEdge, "kind" | "from" | "to">) =>
  `${edge.kind}\n${edge.from}\n${edge.to}`;

/** What changed between two reads of one tree, or null when nothing did. */
export function diffThreadRelationGraphs(
  previous: ThreadRelationGraphResult,
  next: ThreadRelationGraphResult,
): Extract<ThreadRelationGraphStreamItem, { readonly kind: "delta" }> | null {
  const previousNodes = new Map(previous.nodes.map((node) => [node.threadId, node]));
  const previousEdges = new Map(previous.edges.map((edge) => [edgeKey(edge), edge]));
  const nodes = next.nodes.filter((node) => {
    const before = previousNodes.get(node.threadId);
    return before === undefined || !Equal.equals(before, node);
  });
  const edges = next.edges.filter((edge) => {
    const before = previousEdges.get(edgeKey(edge));
    return before === undefined || !Equal.equals(before, edge);
  });
  const nextNodeIds = new Set(next.nodes.map((node) => node.threadId));
  const nextEdgeKeys = new Set(next.edges.map(edgeKey));
  const removedThreadIds = previous.nodes
    .filter((node) => !nextNodeIds.has(node.threadId))
    .map((node) => node.threadId);
  const removedEdges = previous.edges
    .filter((edge) => !nextEdgeKeys.has(edgeKey(edge)))
    .map(({ kind, from, to }) => ({ kind, from, to }));
  if (
    nodes.length === 0 &&
    edges.length === 0 &&
    removedThreadIds.length === 0 &&
    removedEdges.length === 0 &&
    previous.truncated === next.truncated
  ) {
    return null;
  }
  return {
    kind: "delta",
    generatedAt: next.generatedAt,
    nodes,
    removedThreadIds,
    edges,
    removedEdges,
    ...(next.truncated === true ? { truncated: true } : {}),
  };
}

/** Thread events that change nothing the graph shows. */
const IGNORED_THREAD_EVENTS: ReadonlySet<string> = new Set([
  "thread.visit-recorded",
  "thread.visited",
  "thread.marked-unread",
  "thread.bookmark-changed",
  "thread.pinned",
  "thread.unpinned",
  "thread.pin-reordered",
  "thread.active-reordered",
  "thread.tags-updated",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.pull-request-link-updated",
  "thread.pull-request-synced",
  "thread.issue-synced",
  "thread.guest-share-updated",
]);

/**
 * Whether a committed event can change the tree whose threads are `members`. A thread it brings
 * into the tree joins `members` at once, so its own events are not missed before the next read.
 * Streaming output never matches.
 */
export function changesThreadRelationGraph(
  stored: ApplicationStoredEvent,
  members: Set<string>,
): boolean {
  if ("aggregateKind" in stored) return false;
  const { event } = stored;
  if (event.type === "thread.created") {
    const { lineage, launchedBy, delegatedFrom } = event.payload;
    const joins =
      // Who started its run is a lookup away, so every new workflow step is worth a read.
      event.payload.workflowRun !== undefined ||
      [
        lineage.parentThreadId,
        lineage.rootThreadId === event.threadId ? null : lineage.rootThreadId,
        launchedBy?.threadId,
        delegatedFrom?.threadId,
      ].some((id) => id != null && members.has(id));
    if (joins) members.add(event.threadId);
    return joins;
  }
  const isMember = members.has(event.threadId);
  switch (event.type) {
    case "message.updated": {
      if (event.payload.role !== "user" || event.payload.streaming) return false;
      const sender = event.payload.senderThreadId ?? event.payload.linkedSender?.threadId;
      // A first message can make an older agent launch this tree's child.
      if (sender !== undefined && members.has(sender)) {
        members.add(event.threadId);
        return true;
      }
      return isMember;
    }
    case "turn-item.updated":
      return isMember && turnItemCanChangeUserWait(event.payload);
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
      return isMember;
    default:
      return isMember && event.type.startsWith("thread.") && !IGNORED_THREAD_EVENTS.has(event.type);
  }
}

export class ThreadRelationGraph extends Context.Service<
  ThreadRelationGraph,
  {
    /** Builds the indexes the lookups use. Slow the first time on a large database; never fails. */
    readonly ensureIndexes: Effect.Effect<void>;
    /** The whole tree `threadId` belongs to, from its topmost launcher down. */
    readonly build: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadRelationGraphResult, ThreadRelationGraphError>;
    /** The tree once, then only what changes in it. */
    readonly subscribe: (
      threadId: ThreadId,
    ) => Stream.Stream<ThreadRelationGraphStreamItem, ThreadRelationGraphError>;
    /** What the two threads' agents sent each other, newest `limit`, oldest first. */
    readonly messages: (
      input: ThreadRelationMessagesInput,
    ) => Effect.Effect<ThreadRelationMessagesResult, ThreadRelationGraphError>;
  }
>()("t3/orchestration-v2/ThreadRelationGraph") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const rebuildDelay = yield* RebuildDelay;
  const awaitRebuild = Duration.isZero(rebuildDelay) ? Effect.void : Effect.sleep(rebuildDelay);
  // Instant, unlike the indexes, and the lookups need it to exist.
  yield* ensureWorkflowRunStartersTable(sql).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not create the workflow starter table", { cause }),
    ),
  );
  const ensureIndexes: ThreadRelationGraph["Service"]["ensureIndexes"] = Effect.forEach(
    INDEXES,
    (statement) =>
      sql
        .unsafe(statement)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not build a thread graph index", { cause }),
          ),
        ),
    { discard: true },
  ).pipe(Effect.withSpan("ThreadRelationGraph.ensureIndexes"));

  const selectThreadRows = (
    condition: "ids" | "roots" | "launchers" | "runs",
    ids: ReadonlyArray<string>,
  ) => {
    const column = {
      ids: "thread_id",
      roots: ROOT_EXPRESSION,
      launchers: LAUNCHED_BY_EXPRESSION,
      runs: WORKFLOW_RUN_EXPRESSION,
    }[condition];
    return sql<ThreadRow>`
      SELECT
        thread_id,
        json_extract(payload_json, '$.lineage.parentThreadId') AS parent_thread_id,
        json_extract(payload_json, '$.lineage.relationshipToParent') AS relationship,
        json_extract(payload_json, '$.lineage.rootThreadId') AS root_thread_id,
        json_extract(payload_json, '$.launchedBy.threadId') AS launched_by_thread_id,
        json_extract(payload_json, '$.launchedBy.environmentId') AS launched_by_environment_id,
        json_extract(payload_json, '$.delegatedFrom.threadId') AS delegated_from_thread_id,
        json_extract(payload_json, '$.delegatedFrom.environmentId') AS delegated_from_environment_id,
        json_extract(payload_json, '$.delegatedFrom.title') AS delegated_from_title,
        json_extract(payload_json, '$.createdBy') AS created_by,
        json_extract(payload_json, '$.creationSource') AS creation_source,
        json_extract(payload_json, '$.workflowRun.runId') AS workflow_run_id,
        json_extract(payload_json, '$.workflowRun.environmentId') AS workflow_environment_id,
        created_at
      FROM orchestration_v2_projection_threads
      WHERE ${sql.literal(column)} IN (SELECT value FROM json_each(${encodeIds(ids)}))
        AND deleted_at IS NULL AND json_valid(payload_json)
    `.pipe(NodeSqliteClient.readOnly);
  };

  /** The thread that started a run, or the run that invoked it, and so on up. */
  const selectRunStarter = (runId: string) =>
    sql<{ readonly thread_id: string }>`
      WITH RECURSIVE chain(run_id, depth) AS (
        SELECT ${runId}, 0
        UNION ALL
        SELECT run.parent_run_id, chain.depth + 1
        FROM chain JOIN workflow_runs AS run ON run.run_id = chain.run_id
        WHERE run.parent_run_id IS NOT NULL AND chain.depth < 32
      )
      SELECT starter.thread_id AS thread_id
      FROM chain JOIN ${sql.literal(WORKFLOW_RUN_STARTERS_TABLE)} AS starter
        ON starter.run_id = chain.run_id
      ORDER BY chain.depth
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]?.thread_id),
    );

  /** The runs `threadIds` started, and the runs those invoked. */
  const selectStartedRuns = (threadIds: ReadonlyArray<string>) =>
    sql<{ readonly run_id: string; readonly starter: string }>`
      WITH RECURSIVE started(run_id, starter) AS (
        SELECT run_id, thread_id FROM ${sql.literal(WORKFLOW_RUN_STARTERS_TABLE)}
        WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(threadIds)}))
        UNION
        SELECT run.run_id, started.starter
        FROM started JOIN workflow_runs AS run ON run.parent_run_id = started.run_id
      )
      SELECT run_id, starter FROM started
    `.pipe(NodeSqliteClient.readOnly);

  const runStarterOf = (row: ThreadRow, here: EnvironmentId) =>
    row.workflow_run_id !== null && row.workflow_environment_id === here
      ? selectRunStarter(row.workflow_run_id)
      : Effect.undefined;

  const selectThreadRow = (threadId: string) =>
    selectThreadRows("ids", [threadId]).pipe(Effect.map((rows) => rows[0]));

  // The prompt and result can be large, so only the prompt's start leaves SQLite.
  const selectSubagentRows = (parentThreadIds: ReadonlyArray<string>) =>
    sql<SubagentRow>`
      SELECT
        thread_id AS parent_thread_id,
        json_extract(payload_json, '$.status') AS status,
        json_extract(payload_json, '$.childThreadId') AS child_thread_id,
        json_extract(payload_json, '$.remoteChild.environmentId') AS remote_environment_id,
        json_extract(payload_json, '$.remoteChild.threadId') AS remote_thread_id,
        json_extract(payload_json, '$.remoteChild.label') AS remote_label,
        json_extract(payload_json, '$.remoteChild.title') AS remote_title,
        json_extract(payload_json, '$.title') AS title,
        substr(json_extract(payload_json, '$.prompt'), 1, ${THREAD_RELATION_PROMPT_HEAD_MAX_CHARS * 2}) AS prompt,
        json_extract(payload_json, '$.model') AS model,
        json_extract(payload_json, '$.executedModel') AS executed_model,
        json_type(payload_json, '$.workflow') IS NOT NULL AS is_workflow,
        json_extract(payload_json, '$.startedAt') AS started_at,
        json_extract(payload_json, '$.completedAt') AS completed_at,
        updated_at
      FROM orchestration_v2_projection_subagents
      WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(parentThreadIds)}))
        AND json_valid(payload_json)
      ORDER BY updated_at ASC, subagent_id ASC
    `.pipe(NodeSqliteClient.readOnly);

  const firstSenderOf = (threadId: string) =>
    sql<{ readonly sender: string | null }>`
      SELECT json_extract(payload_json, '$.senderThreadId') AS sender
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND role = 'user'
      ORDER BY created_at ASC, message_id ASC
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]?.sender ?? undefined),
    );

  /** Threads whose first message came from one of `senders`. */
  const selectFirstSentThreads = (senders: ReadonlyArray<string>) =>
    sql<{ readonly thread_id: string; readonly sender: string }>`
      SELECT sent.thread_id AS thread_id, ${sql.literal(SENDER_EXPRESSION)} AS sender
      FROM orchestration_v2_projection_messages AS sent
      WHERE sent.role = 'user' AND ${sql.literal(SENDER_EXPRESSION)} IS NOT NULL
        AND ${sql.literal(SENDER_EXPRESSION)} IN (SELECT value FROM json_each(${encodeIds(senders)}))
        AND sent.message_id = (
          SELECT earliest.message_id
          FROM orchestration_v2_projection_messages AS earliest
          WHERE earliest.thread_id = sent.thread_id AND earliest.role = 'user'
          ORDER BY earliest.created_at ASC, earliest.message_id ASC
          LIMIT 1
        )
    `.pipe(NodeSqliteClient.readOnly);

  const selectPromptHeads = (threadIds: ReadonlyArray<string>) =>
    sql<{ readonly thread_id: string; readonly text: string | null }>`
      SELECT wanted.value AS thread_id, (
        SELECT substr(
          json_extract(payload_json, '$.text'), 1, ${THREAD_RELATION_PROMPT_HEAD_MAX_CHARS * 2}
        )
        FROM orchestration_v2_projection_messages
        WHERE thread_id = wanted.value AND role = 'user'
        ORDER BY created_at ASC, message_id ASC
        LIMIT 1
      ) AS text
      FROM json_each(${encodeIds(threadIds)}) AS wanted
    `.pipe(NodeSqliteClient.readOnly);

  const selectMessageEdges = (threadIds: ReadonlyArray<string>) => {
    const ids = encodeIds(threadIds);
    return sql<{
      readonly from_thread_id: string;
      readonly to_thread_id: string;
      readonly count: number;
      readonly last_at: string;
    }>`
      SELECT ${sql.literal(SENDER_EXPRESSION)} AS from_thread_id, thread_id AS to_thread_id,
        COUNT(*) AS count, MAX(created_at) AS last_at
      FROM orchestration_v2_projection_messages
      WHERE role = 'user' AND ${sql.literal(SENDER_EXPRESSION)} IS NOT NULL
        AND ${sql.literal(SENDER_EXPRESSION)} IN (SELECT value FROM json_each(${ids}))
        AND thread_id IN (SELECT value FROM json_each(${ids}))
        AND thread_id <> ${sql.literal(SENDER_EXPRESSION)}
      GROUP BY from_thread_id, to_thread_id
      ORDER BY from_thread_id, to_thread_id
    `.pipe(NodeSqliteClient.readOnly);
  };

  /** Walks up from `start` to the topmost thread this environment holds. */
  const findRoot = Effect.fn("ThreadRelationGraph.findRoot")(function* (
    start: ThreadRow,
    here: EnvironmentId,
  ) {
    const visited = new Set([start.thread_id]);
    let current = start;
    while (true) {
      const firstSender = isInferableLaunch(current)
        ? yield* firstSenderOf(current.thread_id)
        : undefined;
      const link = parentLink(current, here, firstSender, yield* runStarterOf(current, here));
      if (link === null || link.where === "elsewhere") return { root: current, above: link };
      const parent = visited.has(link.threadId) ? undefined : yield* selectThreadRow(link.threadId);
      if (parent === undefined || (link.inferred === true && !createdNoLater(parent, current))) {
        return { root: current, above: null };
      }
      visited.add(parent.thread_id);
      current = parent;
    }
  });

  /** Every thread under `root`, one level at a time, each with its one link to its parent. */
  const expand = Effect.fn("ThreadRelationGraph.expand")(function* (
    root: ThreadRow,
    here: EnvironmentId,
  ) {
    const members = new Map<string, ThreadRow>([[root.thread_id, root]]);
    const links = new Map<string, Extract<ParentLink, { readonly where: "here" }>>();
    const tasks: Array<SubagentRow> = [];
    const waiting = new Map<
      string,
      Map<string, [ThreadRow, Extract<ParentLink, { readonly where: "here" }>]>
    >();
    const loadedFamilies = new Set<string>();
    let truncated = false;

    const offer = (row: ThreadRow, firstSender: string | undefined, runStarter?: string) => {
      const link = parentLink(row, here, firstSender, runStarter);
      if (link === null || link.where !== "here") return;
      const siblings = waiting.get(link.threadId) ?? new Map();
      if (!siblings.has(row.thread_id)) siblings.set(row.thread_id, [row, link]);
      waiting.set(link.threadId, siblings);
    };

    let frontier: ReadonlyArray<ThreadRow> = [root];
    while (frontier.length > 0) {
      const ids = frontier.map((row) => row.thread_id);
      const families = [
        ...new Set(frontier.map((row) => row.root_thread_id ?? row.thread_id)),
      ].filter((family) => !loadedFamilies.has(family));
      for (const family of families) loadedFamilies.add(family);
      const [familyRows, launchedRows, firstSent, taskRows, startedRuns] = yield* Effect.all([
        families.length === 0 ? Effect.succeed([]) : selectThreadRows("roots", families),
        selectThreadRows("launchers", ids),
        selectFirstSentThreads(ids),
        selectSubagentRows(ids),
        selectStartedRuns(ids),
      ]);
      tasks.push(...taskRows);
      for (const row of familyRows) offer(row, undefined);
      for (const row of launchedRows) offer(row, undefined);
      if (startedRuns.length > 0) {
        const starters = new Map(startedRuns.map((run) => [run.run_id, run.starter]));
        for (const row of yield* selectThreadRows("runs", [...starters.keys()])) {
          if (row.workflow_environment_id !== here) continue;
          offer(row, undefined, starters.get(row.workflow_run_id!));
        }
      }

      const sentBy = new Map(firstSent.map((row) => [row.thread_id, row.sender]));
      // A task delegated over a link back to this environment names its thread here.
      const linkedHere = taskRows.flatMap((task) =>
        task.remote_environment_id === here && task.remote_thread_id !== null
          ? [task.remote_thread_id]
          : [],
      );
      const candidates = [...sentBy.keys(), ...linkedHere].filter((id) => !members.has(id));
      if (candidates.length > 0) {
        for (const row of yield* selectThreadRows("ids", candidates)) {
          offer(row, sentBy.get(row.thread_id));
        }
      }

      const next: Array<ThreadRow> = [];
      for (const parent of frontier) {
        const children = [...(waiting.get(parent.thread_id)?.values() ?? [])].sort(
          ([left], [right]) =>
            left.created_at.localeCompare(right.created_at) ||
            left.thread_id.localeCompare(right.thread_id),
        );
        for (const [row, link] of children) {
          if (members.has(row.thread_id)) continue;
          if (link.inferred === true && !createdNoLater(parent, row)) continue;
          if (members.size >= THREAD_RELATION_GRAPH_MAX_NODES) {
            truncated = true;
            continue;
          }
          members.set(row.thread_id, row);
          links.set(row.thread_id, link);
          next.push(row);
        }
      }
      frontier = next;
    }
    return { members, links, tasks, truncated };
  });

  const read = Effect.fn("ThreadRelationGraph.read")(function* (threadId: ThreadId) {
    const here = yield* environment.getEnvironmentId;
    const start = yield* selectThreadRow(threadId);
    if (start === undefined) {
      return yield* new ThreadRelationGraphError({ threadId, reason: "not_found" });
    }
    const { root, above } = yield* findRoot(start, here);
    const tree = yield* expand(root, here);
    const localIds = [...tree.members.keys()];
    const snapshot = yield* threads.getShellSnapshot({
      threadIds: localIds.map((id) => ThreadId.make(id)),
    });
    const shells = new Map<string, OrchestrationV2ThreadShell>(
      [...snapshot.threads, ...snapshot.archivedThreads].map((shell) => [shell.id, shell]),
    );
    const drivers = new Map(
      (yield* providers.getProviders).map((provider) => [provider.instanceId, provider.driver]),
    );

    // Later rows are newer, so a thread resumed by a second task reads its latest one.
    const taskByChild = new Map<string, SubagentRow>();
    const remoteTasks = new Map<string, SubagentRow>();
    for (const task of tree.tasks) {
      if (task.child_thread_id !== null) taskByChild.set(task.child_thread_id, task);
      if (task.remote_thread_id !== null) {
        if (tree.members.has(task.remote_thread_id)) {
          taskByChild.set(task.remote_thread_id, task);
        } else if (task.remote_environment_id !== here) {
          remoteTasks.set(task.remote_thread_id, task);
        }
      }
    }
    const promptHeads = new Map(
      (yield* selectPromptHeads(localIds.filter((id) => !taskByChild.get(id)?.prompt))).map(
        (row) => [row.thread_id, row.text],
      ),
    );

    const nodes: Array<ThreadRelationNode> = [];
    const edges: Array<ThreadRelationEdge> = [];
    for (const [id, row] of tree.members) {
      const shell = shells.get(id);
      // Deleted between the two reads.
      if (shell === undefined) continue;
      const task = taskByChild.get(id);
      const link = tree.links.get(id);
      const status = threadStatus(shell, task);
      const parentTask = link === undefined ? undefined : taskByChild.get(link.threadId);
      const origin: ThreadRelationNode["origin"] =
        link === undefined
          ? row.workflow_run_id !== null
            ? "workflow"
            : above === null
              ? null
              : "remote"
          : row.workflow_run_id !== null || parentTask?.is_workflow === 1
            ? "workflow"
            : link.kind === "spawn"
              ? "subagent"
              : link.kind === "fork"
                ? "fork"
                : "launched";
      nodes.push({
        threadId: ThreadId.make(id),
        environmentId: here,
        title: shell.title,
        driver: drivers.get(shell.providerInstanceId) ?? null,
        model: task?.executed_model ?? task?.model ?? shell.modelSelection.model,
        status,
        createdAt: shell.createdAt,
        ...threadTimes(shell, task, status),
        promptHead: boundPromptHead(task?.prompt || (promptHeads.get(id) ?? null)),
        origin,
      });
      if (link !== undefined) {
        edges.push({
          kind: link.kind,
          from: ThreadId.make(link.threadId),
          to: ThreadId.make(id),
          ...(link.inferred === true ? { inferred: true } : {}),
        });
      }
    }

    // Threads in other environments are leaves: their own trees are read over there.
    for (const [remoteId, task] of remoteTasks) {
      if (task.remote_environment_id === null || nodes.length >= THREAD_RELATION_GRAPH_MAX_NODES) {
        continue;
      }
      const status = taskStatus(task.status);
      nodes.push({
        threadId: ThreadId.make(remoteId),
        environmentId: task.remote_environment_id as EnvironmentId,
        title: task.remote_title ?? task.title,
        ...(task.remote_label === null ? {} : { environmentLabel: task.remote_label }),
        driver: null,
        model: task.executed_model ?? task.model,
        status,
        createdAt: parseDate(task.started_at),
        startedAt: parseDate(task.started_at),
        endedAt: parseDate(task.completed_at),
        promptHead: boundPromptHead(task.prompt),
        origin: "remote",
      });
      edges.push({
        kind: "spawn",
        from: ThreadId.make(task.parent_thread_id),
        to: ThreadId.make(remoteId),
      });
    }

    // The thread elsewhere that started the topmost one here stands above it.
    let rootThreadId = ThreadId.make(root.thread_id);
    if (above !== null && above.where === "elsewhere" && !tree.members.has(above.threadId)) {
      rootThreadId = ThreadId.make(above.threadId);
      nodes.push({
        threadId: rootThreadId,
        environmentId: above.environmentId as EnvironmentId,
        title: above.title,
        driver: null,
        model: null,
        status: "unknown",
        createdAt: null,
        startedAt: null,
        endedAt: null,
        promptHead: null,
        origin: "remote",
      });
      edges.push({ kind: above.kind, from: rootThreadId, to: ThreadId.make(root.thread_id) });
    }

    for (const row of yield* selectMessageEdges(nodes.map((node) => node.threadId))) {
      const lastAt = parseDate(row.last_at);
      edges.push({
        kind: "message",
        from: ThreadId.make(row.from_thread_id),
        to: ThreadId.make(row.to_thread_id),
        count: row.count,
        ...(lastAt === null ? {} : { lastAt }),
      });
    }

    return {
      rootThreadId,
      nodes,
      edges,
      generatedAt: yield* DateTime.now,
      ...(tree.truncated ? { truncated: true } : {}),
    } satisfies ThreadRelationGraphResult;
  });

  const readFailed = (threadId: ThreadId) => (cause: unknown) =>
    isGraphError(cause)
      ? cause
      : new ThreadRelationGraphError({ threadId, reason: "read_failed", cause });

  const build: ThreadRelationGraph["Service"]["build"] = Effect.fn("ThreadRelationGraph.build")(
    function* (threadId) {
      return yield* read(threadId).pipe(Effect.mapError(readFailed(threadId)));
    },
  );

  const subscribe: ThreadRelationGraph["Service"]["subscribe"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Read the cursor first: what commits during the first read is replayed after it.
        const afterSequence = yield* events.latestApplicationSequence.pipe(
          Effect.mapError(readFailed(threadId)),
        );
        let current = yield* build(threadId);
        const members = new Set<string>(current.nodes.map((node) => node.threadId));
        const changes = events
          .streamProjectedApplicationEvents({
            afterSequence,
            project: (stored) => ({ sequence: stored.sequence }),
            filter: (stored) => changesThreadRelationGraph(stored, members),
          })
          .pipe(
            Stream.mapError(readFailed(threadId)),
            // One pending change is enough: the next read sees everything committed before it.
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.mapEffect(() =>
              awaitRebuild.pipe(
                Effect.andThen(build(threadId)),
                Effect.map((next): Option.Option<ThreadRelationGraphStreamItem> => {
                  const previous = current;
                  current = next;
                  for (const node of next.nodes) members.add(node.threadId);
                  if (previous.rootThreadId !== next.rootThreadId) {
                    return Option.some({ kind: "snapshot", graph: next });
                  }
                  return Option.fromNullishOr(diffThreadRelationGraphs(previous, next));
                }),
              ),
            ),
            Stream.filter(Option.isSome),
            Stream.map((item) => item.value),
          );
        return Stream.make<[ThreadRelationGraphStreamItem]>({
          kind: "snapshot",
          graph: current,
        }).pipe(Stream.concat(changes));
      }),
    );

  const messages: ThreadRelationGraph["Service"]["messages"] = Effect.fn(
    "ThreadRelationGraph.messages",
  )(function* (input) {
    const limit = Math.min(
      Math.max(input.limit ?? THREAD_RELATION_MESSAGES_DEFAULT_LIMIT, 1),
      THREAD_RELATION_MESSAGES_MAX_LIMIT,
    );
    const ids = encodeIds([input.a, input.b]);
    const rows = yield* sql<{
      readonly message_id: string;
      readonly thread_id: string;
      readonly sender: string;
      readonly created_at: string;
      readonly text: string | null;
    }>`
      SELECT message_id, thread_id, ${sql.literal(SENDER_EXPRESSION)} AS sender, created_at,
        substr(
          json_extract(payload_json, '$.text'), 1, ${THREAD_RELATION_MESSAGE_PREVIEW_MAX_CHARS * 4}
        ) AS text
      FROM orchestration_v2_projection_messages
      WHERE role = 'user' AND ${sql.literal(SENDER_EXPRESSION)} IS NOT NULL
        AND ${sql.literal(SENDER_EXPRESSION)} IN (SELECT value FROM json_each(${ids}))
        AND thread_id IN (SELECT value FROM json_each(${ids}))
        AND thread_id <> ${sql.literal(SENDER_EXPRESSION)}
      ORDER BY created_at DESC, message_id DESC
      LIMIT ${limit + 1}
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(readFailed(input.a)));
    return {
      messages: rows
        .slice(0, limit)
        .reverse()
        .map((row) => ({
          messageId: MessageId.make(row.message_id),
          threadId: ThreadId.make(row.thread_id),
          senderThreadId: ThreadId.make(row.sender),
          createdAt: DateTime.makeUnsafe(row.created_at),
          preview: messagePreview(row.text ?? ""),
        })),
      hasEarlier: rows.length > limit,
    };
  });

  return ThreadRelationGraph.of({ ensureIndexes, build, subscribe, messages });
});

const isGraphError = Schema.is(ThreadRelationGraphError);

export const layer = Layer.effect(ThreadRelationGraph, make);
