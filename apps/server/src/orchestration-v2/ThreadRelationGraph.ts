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
import { findThreadSkill } from "@t3tools/shared/threadRoles";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  ensureWorkflowRunStartersTable,
  WORKFLOW_RUN_STARTERS_TABLE,
} from "../workflows/forkWorkflowRunStarters.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** The most threads one graph holds. A reference so a test can reach it with a small tree. */
export const MaxNodes = Context.Reference<number>(
  "t3/orchestration-v2/ThreadRelationGraph/MaxNodes",
  {
    defaultValue: () => THREAD_RELATION_GRAPH_MAX_NODES,
  },
);

/** How far into a first prompt a skill name is looked for. */
const SKILL_SCAN_CHARS = 2_000;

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
/** Null for a sender on this machine, which a message names by `senderThreadId`. */
const LINKED_ENVIRONMENT_EXPRESSION =
  "CASE WHEN json_extract(payload_json, '$.senderThreadId') IS NULL THEN json_extract(payload_json, '$.linkedSender.environmentId') END";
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
  readonly side_chat: number | null;
  readonly deleted: number;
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

/** How the work a thread was given went: its subagent task, or its workflow step. */
type Outcome = Pick<SubagentRow, "status" | "started_at" | "completed_at">;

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
  // Only a link names an environment, and none is linked to itself, so one claiming to be this
  // machine is ignored rather than hung under whichever local thread it names.
  if (
    row.delegated_from_thread_id !== null &&
    row.delegated_from_environment_id !== null &&
    row.delegated_from_environment_id !== here
  ) {
    return {
      where: "elsewhere",
      environmentId: row.delegated_from_environment_id,
      threadId: row.delegated_from_thread_id,
      kind: "spawn",
      title: row.delegated_from_title,
    };
  }
  if (row.launched_by_thread_id !== null && row.launched_by_environment_id !== here) {
    return row.launched_by_environment_id === null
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

const byCreation = (left: ThreadRow, right: ThreadRow) =>
  left.created_at.localeCompare(right.created_at) || left.thread_id.localeCompare(right.thread_id);

/**
 * A launcher exists before what it launches. Ids break a tie, so guessed links never form a loop
 * and every starting point guesses the same way.
 */
const precedes = (parent: ThreadRow, child: ThreadRow) => byCreation(parent, child) < 0;

/** The bounded start of a prompt, and its skill when that lies further in than the start. */
function promptFields(text: string | null): Pick<ThreadRelationNode, "promptHead" | "promptSkill"> {
  const promptHead = boundPromptHead(text);
  const skill = findThreadSkill(text ?? "");
  return skill === null || skill === findThreadSkill(promptHead ?? "")
    ? { promptHead }
    : { promptHead, promptSkill: skill };
}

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

/**
 * Whether a message's sender is the thread it names. A link's sender lives in the link's
 * environment, so one claiming a thread here, or to be this machine, is not counted.
 */
const sentFrom = (
  senderEnvironmentId: string,
  linkedEnvironmentId: string | null,
  here: EnvironmentId,
) =>
  linkedEnvironmentId === null
    ? senderEnvironmentId === here
    : linkedEnvironmentId !== here && senderEnvironmentId === linkedEnvironmentId;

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
 * The shell says what a thread is doing now. A subagent or workflow step at rest takes its work's
 * outcome, since a provider-native child has no turns of its own and a step's thread just idles.
 */
function threadStatus(
  shell: OrchestrationV2ThreadShell,
  task: Outcome | undefined,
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
  task: Outcome | undefined,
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
  members: { has(id: string): boolean; add(id: string): unknown },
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
  const maxNodes = yield* MaxNodes;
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
        json_extract(payload_json, '$.lineage.sideChat') AS side_chat,
        deleted_at IS NOT NULL AS deleted,
        created_at
      FROM orchestration_v2_projection_threads
      WHERE ${sql.literal(column)} IN (SELECT value FROM json_each(${encodeIds(ids)}))
        AND json_valid(payload_json)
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
        substr(json_extract(payload_json, '$.prompt'), 1, ${SKILL_SCAN_CHARS}) AS prompt,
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

  /** The latest step each thread ran on this machine, as a task outcome. */
  const selectStepOutcomes = (rows: ReadonlyArray<ThreadRow>) => {
    const steps = rows.filter((row) => row.workflow_run_id !== null && row.deleted === 0);
    if (steps.length === 0) return Effect.succeed(new Map<string, Outcome>());
    return sql<Outcome & { readonly thread_id: string }>`
      SELECT thread_id,
        CASE WHEN status = 'failed' AND detail = 'cancelled' THEN 'cancelled' ELSE status END
          AS status,
        started_at, ended_at AS completed_at
      FROM workflow_steps
      WHERE run_id IN (SELECT value FROM json_each(${encodeIds(steps.map((row) => row.workflow_run_id!))}))
        AND thread_id IN (SELECT value FROM json_each(${encodeIds(steps.map((row) => row.thread_id))}))
        AND environment_id IS NULL
      ORDER BY started_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map(
        (found) => new Map(found.map(({ thread_id, ...outcome }) => [thread_id, outcome])),
      ),
    );
  };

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
        AND json_extract(sent.payload_json, '$.senderThreadId') IS NOT NULL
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
        SELECT substr(json_extract(payload_json, '$.text'), 1, ${SKILL_SCAN_CHARS})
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
      readonly linked_environment_id: string | null;
      readonly to_thread_id: string;
      readonly count: number;
      readonly last_at: string;
    }>`
      SELECT ${sql.literal(SENDER_EXPRESSION)} AS from_thread_id, thread_id AS to_thread_id,
        ${sql.literal(LINKED_ENVIRONMENT_EXPRESSION)} AS linked_environment_id,
        COUNT(*) AS count, MAX(created_at) AS last_at
      FROM orchestration_v2_projection_messages
      WHERE role = 'user' AND ${sql.literal(SENDER_EXPRESSION)} IS NOT NULL
        AND ${sql.literal(SENDER_EXPRESSION)} IN (SELECT value FROM json_each(${ids}))
        AND thread_id IN (SELECT value FROM json_each(${ids}))
        AND thread_id <> ${sql.literal(SENDER_EXPRESSION)}
      GROUP BY from_thread_id, to_thread_id, linked_environment_id
      ORDER BY from_thread_id, to_thread_id, linked_environment_id
    `.pipe(NodeSqliteClient.readOnly);
  };

  /** Walks up from `start` to the topmost thread this environment holds. */
  const findRoot = Effect.fn("ThreadRelationGraph.findRoot")(function* (
    start: ThreadRow,
    here: EnvironmentId,
  ) {
    const visited = [start];
    let current = start;
    while (true) {
      const firstSender = isInferableLaunch(current)
        ? yield* firstSenderOf(current.thread_id)
        : undefined;
      const link = parentLink(current, here, firstSender, yield* runStarterOf(current, here));
      if (link === null || link.where === "elsewhere") return { root: current, above: link };
      const looped = visited.findIndex((row) => row.thread_id === link.threadId);
      if (looped >= 0) {
        // Records that name each other: the oldest in the loop is the root, from any start.
        return { root: visited.slice(looped).toSorted(byCreation)[0]!, above: null };
      }
      const parent = yield* selectThreadRow(link.threadId);
      if (parent === undefined || (link.inferred === true && !precedes(parent, current))) {
        return { root: current, above: null };
      }
      visited.push(parent);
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
      const candidates = [...sentBy.keys()].filter((id) => !members.has(id));
      if (candidates.length > 0) {
        for (const row of yield* selectThreadRows("ids", candidates)) {
          offer(row, sentBy.get(row.thread_id));
        }
      }

      const next: Array<ThreadRow> = [];
      for (const parent of frontier) {
        const children = [...(waiting.get(parent.thread_id)?.values() ?? [])].sort(
          ([left], [right]) => byCreation(left, right),
        );
        for (const [row, link] of children) {
          if (members.has(row.thread_id)) continue;
          if (link.inferred === true && !precedes(parent, row)) continue;
          if (members.size >= maxNodes) {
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

  const notFound = (threadId: ThreadId) =>
    new ThreadRelationGraphError({ threadId, reason: "not_found" });

  /** `anchored` reads the tree from a root that may since have been deleted. */
  const read = Effect.fn("ThreadRelationGraph.read")(function* (
    threadId: ThreadId,
    anchored = false,
  ) {
    const here = yield* environment.getEnvironmentId;
    const start = yield* selectThreadRow(threadId);
    if (start === undefined || (start.deleted === 1 && !anchored)) {
      return yield* notFound(threadId);
    }
    const { root, above } = yield* findRoot(start, here);
    const tree = yield* expand(root, here);
    const localIds = [...tree.members.values()].flatMap((row) =>
      row.deleted === 1 ? [] : [row.thread_id],
    );
    const snapshot = yield* threads.getShellSnapshot({
      threadIds: localIds.map((id) => ThreadId.make(id)),
    });
    const shells = new Map<string, OrchestrationV2ThreadShell>(
      [...snapshot.threads, ...snapshot.archivedThreads].map((shell) => [shell.id, shell]),
    );
    const drivers = new Map(
      (yield* providers.getProviders).map((provider) => [provider.instanceId, provider.driver]),
    );

    // A thread without a shell is gone, whether deleted before or between the two reads. It stays
    // only while threads that are still here hang under it. Members list parents before children.
    const kept = new Set<string>();
    for (const id of [...tree.members.keys()].reverse()) {
      if (!shells.has(id) && !kept.has(id)) continue;
      kept.add(id);
      const parent = tree.links.get(id)?.threadId;
      if (parent !== undefined) kept.add(parent);
    }

    // Later rows are newer, so a thread resumed by a second task reads its latest one.
    const taskByChild = new Map<string, SubagentRow>();
    const remoteTasks = new Map<string, SubagentRow>();
    for (const task of tree.tasks) {
      if (task.child_thread_id !== null) taskByChild.set(task.child_thread_id, task);
      if (
        task.remote_thread_id !== null &&
        task.remote_environment_id !== here &&
        kept.has(task.parent_thread_id)
      ) {
        remoteTasks.set(task.remote_thread_id, task);
      }
    }
    const stepOutcomes = yield* selectStepOutcomes([...tree.members.values()]);
    const promptHeads = new Map(
      (yield* selectPromptHeads(localIds.filter((id) => !taskByChild.get(id)?.prompt))).map(
        (row) => [row.thread_id, row.text],
      ),
    );

    const nodes: Array<ThreadRelationNode> = [];
    const edges: Array<ThreadRelationEdge> = [];
    for (const [id, row] of tree.members) {
      if (!kept.has(id)) continue;
      const shell = shells.get(id);
      const task = taskByChild.get(id);
      const link = tree.links.get(id);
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
                ? row.side_chat === 1
                  ? "side-chat"
                  : "fork"
                : "launched";
      const identity = { threadId: ThreadId.make(id), environmentId: here, origin };
      if (shell === undefined) {
        nodes.push({
          ...identity,
          title: null,
          driver: null,
          model: null,
          status: "stopped",
          createdAt: parseDate(row.created_at),
          startedAt: null,
          endedAt: null,
          promptHead: null,
          deleted: true,
        });
      } else {
        const outcome = task ?? stepOutcomes.get(id);
        const status = threadStatus(shell, outcome);
        nodes.push({
          ...identity,
          title: shell.title,
          driver: drivers.get(shell.providerInstanceId) ?? null,
          model: task?.executed_model ?? task?.model ?? shell.modelSelection.model,
          status,
          createdAt: shell.createdAt,
          ...threadTimes(shell, outcome, status),
          ...promptFields(task?.prompt || (promptHeads.get(id) ?? null)),
        });
      }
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
      if (task.remote_environment_id === null || nodes.length >= maxNodes) {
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
        ...promptFields(task.prompt),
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

    const present = new Map<string, EnvironmentId>(
      nodes.flatMap((node) => (node.deleted ? [] : [[node.threadId, node.environmentId] as const])),
    );
    for (const row of yield* selectMessageEdges([...present.keys()])) {
      const sender = present.get(row.from_thread_id)!;
      if (!sentFrom(sender, row.linked_environment_id, here)) continue;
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

  /** The tree under `anchor` after each batch of changes that altered it. */
  const follow = (anchor: ThreadId, first: ThreadRelationGraphResult, afterSequence: number) => {
    const members = new Set<string>(first.nodes.map((node) => node.threadId));
    // The newest event the last read is sure to have seen.
    let covered = afterSequence;
    // Threads that joined since the last read began, which that read may have been too early for.
    let joined = new Set<string>();
    const watched = {
      has: (id: string) => members.has(id),
      add: (id: string) => {
        members.add(id);
        joined.add(id);
      },
    };
    const rebuild = Effect.gen(function* () {
      // Taken before the read: everything up to here is committed, so the read sees it.
      const cursor = yield* events.latestApplicationSequence;
      joined = new Set();
      const next = yield* read(anchor, true);
      covered = cursor;
      // Only the tree's own threads stay watched, so a thread it merely wrote to is let go.
      members.clear();
      for (const node of next.nodes) members.add(node.threadId);
      for (const id of joined) members.add(id);
      return next;
    });
    return events
      .streamProjectedApplicationEvents({
        afterSequence,
        project: (stored) => ({ sequence: stored.sequence }),
        filter: (stored) => changesThreadRelationGraph(stored, watched),
      })
      .pipe(
        // One pending change is enough: the next read sees everything committed before it.
        Stream.buffer({ capacity: 1, strategy: "sliding" }),
        Stream.filter((change) => change.sequence > covered),
        Stream.mapEffect(() => awaitRebuild.pipe(Effect.andThen(rebuild))),
      );
  };

  // One feed per tree, keyed by its topmost thread here and shared by everyone watching a thread
  // in it, so a change is read once. It closes when its last watcher leaves.
  const feeds = yield* RcMap.make({
    lookup: Effect.fn("ThreadRelationGraph.feed")(function* (rootId: string) {
      const anchor = ThreadId.make(rootId);
      // Read the cursor first: what commits during the first read is replayed after it.
      const afterSequence = yield* events.latestApplicationSequence.pipe(
        Effect.mapError(readFailed(anchor)),
      );
      const first = yield* read(anchor, true).pipe(Effect.mapError(readFailed(anchor)));
      const feed = yield* SubscriptionRef.make(
        Result.succeed(first) as Result.Result<ThreadRelationGraphResult, ThreadRelationGraphError>,
      );
      let current = first;
      yield* follow(anchor, first, afterSequence).pipe(
        Stream.runForEach((next) => {
          const unchanged =
            next.rootThreadId === current.rootThreadId &&
            diffThreadRelationGraphs(current, next) === null;
          if (unchanged) return Effect.void;
          current = next;
          return SubscriptionRef.set(feed, Result.succeed(next));
        }),
        Effect.mapError(readFailed(anchor)),
        Effect.catch((error) => SubscriptionRef.set(feed, Result.fail(error))),
        Effect.forkScoped,
      );
      return feed;
    }),
  });

  const liveThreadRow = Effect.fn("ThreadRelationGraph.liveThreadRow")(function* (
    threadId: ThreadId,
  ) {
    const row = yield* selectThreadRow(threadId);
    if (row === undefined || row.deleted === 1) return yield* notFound(threadId);
    return row;
  });

  const rootOf = Effect.fn("ThreadRelationGraph.rootOf")(function* (threadId: ThreadId) {
    const start = yield* liveThreadRow(threadId);
    return (yield* findRoot(start, yield* environment.getEnvironmentId)).root.thread_id;
  });

  const subscribe: ThreadRelationGraph["Service"]["subscribe"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const rootId = yield* rootOf(threadId).pipe(Effect.mapError(readFailed(threadId)));
        const feed = yield* RcMap.get(feeds, rootId);
        let sent: ThreadRelationGraphResult | undefined;
        return SubscriptionRef.changes(feed).pipe(
          // A slow client skips to the latest tree and is sent the difference from what it has.
          Stream.buffer({ capacity: 1, strategy: "sliding" }),
          Stream.mapEffect((result) =>
            Effect.gen(function* () {
              if (Result.isFailure(result)) {
                return yield* new ThreadRelationGraphError({
                  threadId,
                  reason: result.failure.reason,
                  cause: result.failure.cause,
                });
              }
              const next = result.success;
              const own = next.nodes.find((node) => node.threadId === threadId);
              if (own?.deleted === true) return yield* notFound(threadId);
              // A tree over the limit may leave the watched thread itself out. Otherwise a tree
              // without it is either out of date, so the next one is awaited, or it is gone.
              if (own === undefined && next.truncated !== true) {
                yield* liveThreadRow(threadId).pipe(Effect.mapError(readFailed(threadId)));
                return Option.none<ThreadRelationGraphStreamItem>();
              }
              const previous = sent;
              sent = next;
              return Option.fromNullishOr<ThreadRelationGraphStreamItem | null>(
                previous === undefined || previous.rootThreadId !== next.rootThreadId
                  ? { kind: "snapshot", graph: next }
                  : diffThreadRelationGraphs(previous, next),
              );
            }),
          ),
          Stream.filter(Option.isSome),
          Stream.map((item) => item.value),
        );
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
    const here = yield* environment.getEnvironmentId;
    const local = new Set(
      (yield* selectThreadRows("ids", [input.a, input.b]).pipe(
        Effect.mapError(readFailed(input.a)),
      )).map((row) => row.thread_id),
    );
    // The same rule as `sentFrom`: a link's sender is never a thread here, nor from here.
    const localPairIds = encodeIds([...local]);
    const rows = yield* sql<{
      readonly message_id: string;
      readonly thread_id: string;
      readonly sender: string;
      readonly created_at: string;
      readonly text: string | null;
      readonly opening: number;
    }>`
      SELECT message_id, thread_id, ${sql.literal(SENDER_EXPRESSION)} AS sender, created_at,
        substr(
          json_extract(payload_json, '$.text'), 1, ${THREAD_RELATION_MESSAGE_PREVIEW_MAX_CHARS * 4}
        ) AS text,
        coalesce((
          SELECT CASE
            WHEN json_extract(receiver.payload_json, '$.launchedBy.threadId') IS NULL THEN NULL
            ELSE sent.message_id IS json_extract(receiver.payload_json, '$.launchedBy.messageId')
          END
          FROM orchestration_v2_projection_threads AS receiver
          WHERE receiver.thread_id = sent.thread_id
        ), sent.message_id = (
          SELECT earliest.message_id
          FROM orchestration_v2_projection_messages AS earliest
          WHERE earliest.thread_id = sent.thread_id AND earliest.role = 'user'
          ORDER BY earliest.created_at ASC, earliest.message_id ASC
          LIMIT 1
        )) AS opening
      FROM orchestration_v2_projection_messages AS sent
      WHERE role = 'user' AND ${sql.literal(SENDER_EXPRESSION)} IS NOT NULL
        AND ${sql.literal(SENDER_EXPRESSION)} IN (SELECT value FROM json_each(${ids}))
        AND thread_id IN (SELECT value FROM json_each(${ids}))
        AND thread_id <> ${sql.literal(SENDER_EXPRESSION)}
        AND CASE
          WHEN ${sql.literal(LINKED_ENVIRONMENT_EXPRESSION)} IS NULL
            THEN ${sql.literal(SENDER_EXPRESSION)} IN (SELECT value FROM json_each(${localPairIds}))
          ELSE ${sql.literal(LINKED_ENVIRONMENT_EXPRESSION)} <> ${here}
            AND ${sql.literal(SENDER_EXPRESSION)} NOT IN (SELECT value FROM json_each(${localPairIds}))
        END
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
          ...(row.opening === 1 ? { opening: true } : {}),
        })),
      hasEarlier: rows.length > limit,
    };
  });

  return ThreadRelationGraph.of({ ensureIndexes, build, subscribe, messages });
});

const isGraphError = Schema.is(ThreadRelationGraphError);

export const layer = Layer.effect(ThreadRelationGraph, make);
