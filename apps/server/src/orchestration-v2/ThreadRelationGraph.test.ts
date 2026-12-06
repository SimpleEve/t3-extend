import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  THREAD_RELATION_PROMPT_HEAD_MAX_CHARS,
  ThreadRelationGraphStreamItem,
  type NodeId,
  type OrchestrationV2LinkOrigin,
  type OrchestrationV2ThreadLaunchedBy,
  type ServerProvider,
  type ThreadRelationGraph as ThreadRelationGraphResult,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as WorkflowStore from "../workflows/WorkflowStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadRelationGraph from "./ThreadRelationGraph.ts";

const here = EnvironmentId.make("environment:here");
const elsewhere = EnvironmentId.make("environment:elsewhere");
const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const projectId = ProjectId.make("project:thread-relation-graph");

const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in graph tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

function makeLayer(
  name: string,
  options: {
    readonly maxNodes?: number;
    readonly onRead?: () => void;
    readonly rebuildDelay?: Duration.Duration;
  } = {},
) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerThreadManagement = ThreadManagement.layer.pipe(
    Layer.provide(layerOrchestrator),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  );
  // One shell snapshot is read per rebuild of a tree.
  const layerCountedThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (service) => ({
      ...service,
      getShellSnapshot: (input: Parameters<typeof service.getShellSnapshot>[0]) => {
        options.onRead?.();
        return service.getShellSnapshot(input);
      },
    })),
  ).pipe(Layer.provide(layerThreadManagement));
  const layerGraph = ThreadRelationGraph.layer.pipe(
    // No wait before a re-read, so a test awaits the delta itself rather than the test clock.
    Layer.provide(
      Layer.succeed(ThreadRelationGraph.RebuildDelay, options.rebuildDelay ?? Duration.zero),
    ),
    Layer.provide(
      options.maxNodes === undefined
        ? Layer.empty
        : Layer.succeed(ThreadRelationGraph.MaxNodes, options.maxNodes),
    ),
    Layer.provide(layerCountedThreads),
    Layer.provide(OrchestrationEventStore.layer),
    Layer.provide(
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(here),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([{ instanceId, driver } as unknown as ServerProvider]),
      }),
    ),
    Layer.provide(layerDatabase),
  );
  return Layer.mergeAll(
    layerGraph,
    layerOrchestrator,
    layerDatabase,
    WorkflowStore.layer.pipe(Layer.provide(layerDatabase)),
  );
}

const createThread = (input: {
  readonly id: ThreadId;
  readonly title: string;
  readonly by?: "user" | "agent";
  readonly launchedBy?: OrchestrationV2ThreadLaunchedBy;
  readonly linkOrigin?: OrchestrationV2LinkOrigin;
  /** Set for a T3 Workflows agent step: the run it works for. */
  readonly workflowRun?: { readonly runId: string; readonly environmentId?: EnvironmentId };
  /** The first message, with the thread whose agent sent it. */
  readonly message?: { readonly text: string; readonly sender?: ThreadId };
  /** Leaves the clock alone, so the next thread is created at the same moment. */
  readonly sameInstant?: boolean;
}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const agent = input.by === "agent";
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${input.id}`),
      threadId: input.id,
      projectId,
      title: input.title,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: input.workflowRun !== undefined ? "system" : agent ? "agent" : "user",
      creationSource: input.workflowRun !== undefined ? "server" : agent ? "mcp" : "web",
      ...(input.workflowRun === undefined
        ? {}
        : {
            workflowRun: {
              environmentId: input.workflowRun.environmentId ?? here,
              runId: input.workflowRun.runId,
              workflow: "release",
              step: input.title,
            },
          }),
      // A launch that carries a message names it, as the launch tools do.
      ...(input.launchedBy === undefined
        ? {}
        : {
            launchedBy:
              input.message === undefined
                ? input.launchedBy
                : { messageId: MessageId.make(`message:${input.id}`), ...input.launchedBy },
          }),
      ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
      ...(input.message === undefined
        ? {}
        : {
            initialMessage: {
              messageId: MessageId.make(`message:${input.id}`),
              text: input.message.text,
              attachments: [],
              ...(input.message.sender === undefined
                ? {}
                : { senderThreadId: input.message.sender }),
            },
          }),
    });
    // Threads are told apart by creation time, as launches that follow one another are.
    if (input.sameInstant !== true) yield* TestClock.adjust("1 millis");
  });

const send = (input: {
  readonly key: string;
  readonly from: ThreadId;
  readonly to: ThreadId;
  readonly text: string;
}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${input.key}`),
      threadId: input.to,
      messageId: MessageId.make(`message:${input.key}`),
      senderThreadId: input.from,
      text: input.text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "mcp",
    });
    yield* TestClock.adjust("1 millis");
  });

const delegate = (parentThreadId: ThreadId, key: string, task: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const before = yield* orchestrator.getThreadProjection(parentThreadId);
    const run = before.runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${key}`),
      parentThreadId,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    yield* TestClock.adjust("1 millis");
    const after = yield* orchestrator.getThreadProjection(parentThreadId);
    const known = new Set(before.subagents.map((row) => row.id));
    const row = after.subagents.find((candidate) => !known.has(candidate.id))!;
    return { taskId: row.id, childThreadId: row.childThreadId! };
  });

/** Ends a delegated task and its child's turn, as the provider's terminal events would. */
const completeTask = (
  parentThreadId: ThreadId,
  task: { taskId: NodeId; childThreadId: ThreadId },
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    const child = yield* orchestrator.getThreadProjection(task.childThreadId);
    const row = parent.subagents.find((candidate) => candidate.id === task.taskId)!;
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make(`event:complete-run:${task.childThreadId}`),
          type: "run.updated",
          threadId: task.childThreadId,
          runId: child.runs[0]!.id,
          occurredAt: now,
          payload: { ...child.runs[0]!, status: "completed", completedAt: now },
        },
        {
          id: EventId.make(`event:complete-task:${task.taskId}`),
          type: "subagent.updated",
          threadId: parentThreadId,
          runId: row.runId!,
          nodeId: row.id,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            ...row,
            status: "completed",
            result: "done",
            completedAt: now,
            updatedAt: now,
          },
        },
      ],
    });
  });

const A = ThreadId.make("thread:graph:A");
const B = ThreadId.make("thread:graph:B");
const C = ThreadId.make("thread:graph:C");

/** A coordinates; it launched B and C. B delegated three tasks, one finished. C wrote to A twice. */
const seedDemoTree = Effect.gen(function* () {
  yield* createThread({
    id: A,
    title: "总主控",
    message: { text: "Run the whole plan" },
  });
  yield* createThread({
    id: B,
    title: "Batch one",
    by: "agent",
    launchedBy: { threadId: A },
    message: { text: "Own batch one", sender: A },
  });
  yield* createThread({
    id: C,
    title: "Batch two",
    by: "agent",
    launchedBy: { threadId: A },
    message: { text: "Own batch two", sender: A },
  });
  const implement = yield* delegate(B, "implement", "/eo-implement the first batch");
  const testing = yield* delegate(B, "test", "/eo-test the first batch");
  const review = yield* delegate(B, "review", "/eo-review the first batch");
  yield* completeTask(B, testing);
  yield* send({
    key: "c-to-a-1",
    from: C,
    to: A,
    text: "Batch two is half done\n\nDetails later\nmore",
  });
  yield* send({ key: "c-to-a-2", from: C, to: A, text: "Batch two is done" });
  return { implement, testing, review };
});

const nodeOf = (graph: ThreadRelationGraphResult, threadId: ThreadId) =>
  graph.nodes.find((node) => node.threadId === threadId)!;

const links = (graph: ThreadRelationGraphResult) =>
  graph.edges
    .filter((edge) => edge.kind !== "message")
    .map((edge) => `${edge.kind}${edge.inferred ? "?" : ""} ${edge.from} ${edge.to}`)
    .toSorted();

const messageCounts = (graph: ThreadRelationGraphResult) =>
  graph.edges
    .filter((edge) => edge.kind === "message")
    .map((edge) => `${edge.from} ${edge.to} ${edge.count}`)
    .toSorted();

it.effect("draws one tree from every thread in it, with who messaged whom", () =>
  Effect.gen(function* () {
    const tasks = yield* seedDemoTree;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(A);

    for (const start of [B, C, tasks.testing.childThreadId, tasks.review.childThreadId]) {
      const other = yield* graphs.build(start);
      assert.equal(other.rootThreadId, A);
      assert.deepEqual(
        other.nodes.map((node) => node.threadId),
        graph.nodes.map((node) => node.threadId),
      );
      assert.deepEqual(other.edges, graph.edges);
    }

    const { implement, testing, review } = tasks;
    assert.equal(graph.rootThreadId, A);
    assert.equal(graph.nodes.length, 6);
    assert.deepEqual(
      links(graph),
      [
        `launch ${A} ${B}`,
        `launch ${A} ${C}`,
        `spawn ${B} ${implement.childThreadId}`,
        `spawn ${B} ${testing.childThreadId}`,
        `spawn ${B} ${review.childThreadId}`,
      ].toSorted(),
    );
    assert.deepEqual(
      messageCounts(graph),
      [
        `${A} ${B} 1`,
        `${A} ${C} 1`,
        `${C} ${A} 2`,
        `${B} ${implement.childThreadId} 1`,
        `${B} ${testing.childThreadId} 1`,
        `${B} ${review.childThreadId} 1`,
      ].toSorted(),
    );

    assert.deepInclude(nodeOf(graph, A), {
      origin: null,
      status: "running",
      title: "总主控",
      driver,
      model: "gpt-5.4",
      environmentId: here,
      promptHead: "Run the whole plan",
    });
    assert.deepInclude(nodeOf(graph, B), { origin: "launched", status: "running" });
    assert.deepInclude(nodeOf(graph, testing.childThreadId), {
      origin: "subagent",
      status: "completed",
      promptHead: "/eo-test the first batch",
    });
    assert.isNotNull(nodeOf(graph, testing.childThreadId).endedAt);
    assert.deepInclude(nodeOf(graph, review.childThreadId), { status: "running", endedAt: null });
    // A launch is not lineage: B stays a top-level thread, and its subagents inherit nothing.
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const launched = (yield* orchestrator.getThreadProjection(B)).thread;
    assert.deepEqual(launched.launchedBy, {
      threadId: A,
      messageId: MessageId.make(`message:${B}`),
    });
    assert.isNull(launched.lineage.parentThreadId);
    assert.isUndefined(
      (yield* orchestrator.getThreadProjection(review.childThreadId)).thread.launchedBy,
    );

    const between = yield* graphs.messages({ a: A, b: C });
    assert.deepEqual(
      between.messages.map((message) => [
        message.senderThreadId,
        message.threadId,
        message.preview,
        message.opening === true,
      ]),
      [
        [A, C, "Own batch two", true],
        [C, A, "Batch two is half done\nDetails later", false],
        [C, A, "Batch two is done", false],
      ],
    );
    assert.isFalse(between.hasEarlier);
    const newest = yield* graphs.messages({ a: C, b: A, limit: 1 });
    assert.deepEqual(
      newest.messages.map((message) => message.preview),
      ["Batch two is done"],
    );
    assert.isTrue(newest.hasEarlier);
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-demo"))),
);

it.effect("sends the tree once, then only what changes in it", () =>
  Effect.gen(function* () {
    const tasks = yield* seedDemoTree;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const items = yield* Queue.unbounded<ThreadRelationGraphStreamItem>();
    const fiber = yield* graphs.subscribe(A).pipe(
      Stream.runForEach((item) => Queue.offer(items, item)),
      Effect.forkScoped,
    );
    const first = yield* Queue.take(items);
    assert.equal(first.kind, "snapshot");

    yield* completeTask(B, tasks.review);
    const finished = yield* Queue.take(items);
    assert.equal(finished.kind, "delta");
    if (finished.kind !== "delta") return;
    assert.deepEqual(
      finished.nodes.map((node) => [node.threadId, node.status]),
      [[tasks.review.childThreadId, "completed"]],
    );
    assert.deepEqual(
      [finished.edges, finished.removedEdges, finished.removedThreadIds],
      [[], [], []],
    );

    const added = yield* delegate(B, "fix", "/eo-fix what review found");
    const grown = yield* Queue.take(items);
    assert.equal(grown.kind, "delta");
    if (grown.kind !== "delta") return;
    assert.deepEqual(
      grown.nodes.map((node) => node.threadId),
      [added.childThreadId],
    );
    assert.sameDeepMembers(
      grown.edges.map((edge) => [edge.kind, edge.from, edge.to]),
      [
        ["spawn", B, added.childThreadId],
        ["message", B, added.childThreadId],
      ],
    );
    yield* Fiber.interrupt(fiber);
  }).pipe(Effect.scoped, Effect.provide(makeLayer("thread-relation-graph-live"))),
);

it.effect("hangs older agent launches under whoever sent their first message, as a guess", () =>
  Effect.gen(function* () {
    const older = ThreadId.make("thread:graph:older");
    const silent = ThreadId.make("thread:graph:silent");
    const mine = ThreadId.make("thread:graph:mine");
    yield* createThread({ id: A, title: "Coordinator", message: { text: "Go" } });
    yield* createThread({
      id: older,
      title: "Launched before launches were recorded",
      by: "agent",
      message: { text: "Do the old work", sender: A },
    });
    yield* createThread({ id: silent, title: "No clues", by: "agent" });
    // The user's own thread that an agent happens to write to first is nobody's child.
    yield* createThread({ id: mine, title: "Mine" });
    yield* send({ key: "to-mine", from: A, to: mine, text: "hello" });

    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    for (const start of [A, older]) {
      const graph = yield* graphs.build(start);
      assert.equal(graph.rootThreadId, A);
      assert.deepEqual(links(graph), [`launch? ${A} ${older}`]);
      assert.deepInclude(nodeOf(graph, older), { origin: "launched" });
    }
    for (const alone of [silent, mine]) {
      const graph = yield* graphs.build(alone);
      assert.equal(graph.rootThreadId, alone);
      assert.deepEqual(
        graph.nodes.map((node) => node.threadId),
        [alone],
      );
    }
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-legacy"))),
);

it.effect("shows the thread elsewhere that launched a tree, only for work a link started", () =>
  Effect.gen(function* () {
    const stamped = ThreadId.make("thread:graph:stamped");
    const unstamped = ThreadId.make("thread:graph:unstamped");
    const coordinator = ThreadId.make("thread:remote:coordinator");
    const launchedBy = { threadId: coordinator, environmentId: elsewhere };
    yield* createThread({
      id: stamped,
      title: "Launched from the laptop",
      by: "agent",
      launchedBy,
      linkOrigin: { sessionId: "session:link", label: "Laptop", access: "full-access" },
    });
    yield* createThread({
      id: unstamped,
      title: "A client cannot claim a remote parent",
      launchedBy,
    });

    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(stamped);
    assert.equal(graph.rootThreadId, coordinator);
    assert.deepEqual(links(graph), [`launch ${coordinator} ${stamped}`]);
    assert.deepInclude(nodeOf(graph, coordinator), {
      environmentId: elsewhere,
      status: "unknown",
      title: null,
      origin: "remote",
    });
    assert.deepEqual(
      (yield* graphs.build(unstamped)).nodes.map((node) => node.threadId),
      [unstamped],
    );
    const missing = yield* graphs.build(ThreadId.make("thread:missing")).pipe(Effect.flip);
    assert.equal(missing.reason, "not_found");
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-remote"))),
);

const encodeItem = Schema.encodeEffect(Schema.fromJsonString(ThreadRelationGraphStreamItem));

it.effect("holds a 200-thread tree in a bounded snapshot and a small delta", () =>
  Effect.gen(function* () {
    const longPrompt = `/eo-implement ${"Carry out this part of the plan and report back. ".repeat(40)}`;
    yield* createThread({ id: A, title: "Coordinator", message: { text: "Go" } });
    const managers = Array.from({ length: 9 }, (_, index) =>
      ThreadId.make(`thread:graph:manager:${index}`),
    );
    for (const [index, manager] of managers.entries()) {
      yield* createThread({
        id: manager,
        title: `Batch coordinator ${index + 1}`,
        by: "agent",
        launchedBy: { threadId: A },
        message: { text: longPrompt, sender: A },
      });
    }
    let lastTask: { taskId: NodeId; childThreadId: ThreadId } | undefined;
    for (let index = 0; index < 190; index++) {
      lastTask = yield* delegate(managers[index % managers.length]!, `scale-${index}`, longPrompt);
    }

    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(A);
    assert.equal(graph.nodes.length, 200);
    assert.isUndefined(graph.truncated);
    assert.isAtMost(
      Math.max(...graph.nodes.map((node) => node.promptHead?.length ?? 0)),
      THREAD_RELATION_PROMPT_HEAD_MAX_CHARS,
    );
    // 199 links and 199 message counts; 2,000 characters of prompt per thread stay behind.
    const snapshot = yield* encodeItem({ kind: "snapshot", graph });
    assert.isBelow(Buffer.byteLength(snapshot), 170 * 1024);

    const next = ThreadRelationGraph.diffThreadRelationGraphs(graph, yield* graphs.build(A));
    assert.isNull(next, "an unchanged tree sends nothing");
    const finishedTask = yield* Effect.succeed(lastTask!);
    const owner = managers[189 % managers.length]!;
    yield* completeTask(owner, finishedTask);
    const delta = ThreadRelationGraph.diffThreadRelationGraphs(graph, yield* graphs.build(A));
    assert.deepEqual(
      delta?.nodes.map((node) => node.threadId),
      [finishedTask.childThreadId],
    );
    assert.isBelow(Buffer.byteLength(yield* encodeItem(delta!)), 2 * 1024);
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-scale"))),
);

it("ignores the events that stream while a turn runs", () => {
  const members = new Set<string>([A]);
  const event = (type: string, threadId: ThreadId, payload: unknown) =>
    ({ sequence: 1, event: { type, threadId, payload } }) as never;
  const changes = (type: string, threadId: ThreadId, payload: unknown) =>
    ThreadRelationGraph.changesThreadRelationGraph(event(type, threadId, payload), members);
  assert.isFalse(changes("message.updated", A, { role: "assistant", streaming: true }));
  assert.isFalse(changes("turn-item.updated", A, { type: "command_execution" }));
  assert.isFalse(changes("node.updated", A, {}));
  assert.isFalse(changes("thread.visit-recorded", A, {}));
  assert.isFalse(changes("run.updated", B, {}));
  assert.isTrue(changes("run.updated", A, {}));
  assert.isTrue(changes("subagent.updated", A, {}));
  // A thread joins as soon as it is created, so its own events are heard before the next read.
  assert.isTrue(
    changes("thread.created", B, {
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: B },
      launchedBy: { threadId: A },
    }),
  );
  assert.isTrue(changes("run.updated", B, {}));
});

const graphIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'index' AND name LIKE 'fork_thread_relation%' AND tbl_name LIKE 'orchestration%'
    ORDER BY name
  `;
  return rows.map((row) => row.name);
});

it.effect("answers before its indexes exist, and the same once they do", () =>
  Effect.gen(function* () {
    yield* seedDemoTree;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    // Constructing the service builds nothing, so it never holds up the server's start.
    assert.deepEqual(yield* graphIndexes, []);
    const before = yield* graphs.build(A);
    const between = yield* graphs.messages({ a: A, b: C });

    yield* graphs.ensureIndexes;
    yield* graphs.ensureIndexes;
    assert.deepEqual(yield* graphIndexes, [
      "fork_thread_relation_launched_by_idx",
      "fork_thread_relation_message_sender_idx",
      "fork_thread_relation_workflow_run_idx",
    ]);
    const after = yield* graphs.build(A);
    assert.deepEqual([after.nodes, after.edges], [before.nodes, before.edges]);
    assert.deepEqual(yield* graphs.messages({ a: A, b: C }), between);
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-indexes"))),
);

it.effect("keeps answering when an index cannot be built, and still builds the others", () =>
  Effect.gen(function* () {
    yield* seedDemoTree;
    const sql = yield* SqlClient.SqlClient;
    // A table holding the name makes CREATE INDEX fail, as a full disk or a busy database would.
    yield* sql`CREATE TABLE fork_thread_relation_launched_by_idx (taken INTEGER)`;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    yield* graphs.ensureIndexes;
    assert.deepEqual(yield* graphIndexes, [
      "fork_thread_relation_message_sender_idx",
      "fork_thread_relation_workflow_run_idx",
    ]);
    assert.equal((yield* graphs.build(A)).nodes.length, 6);
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-index-failure"))),
);

/**
 * What the Claude adapter writes for a workflow: a coordinator task on the thread that started it,
 * whose record names each member's thread, and each member as a subagent of the coordinator.
 */
const runClaudeWorkflow = (owner: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const coordinator = yield* delegate(owner, "coordinator", "Run the review workflow");
    const member = ThreadId.make("thread:graph:workflow-member");
    const parent = (yield* orchestrator.getThreadProjection(coordinator.childThreadId)).thread;
    const row = (yield* orchestrator.getThreadProjection(owner)).subagents.find(
      (candidate) => candidate.id === coordinator.taskId,
    )!;
    const now = yield* DateTime.now;
    const memberTask = {
      ...row,
      id: `${row.id}:member` as NodeId,
      threadId: coordinator.childThreadId,
      runId: null,
      origin: "provider_native" as const,
      childThreadId: member,
      prompt: "Review the first file",
      title: "review:first",
      status: "running" as const,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const base = { driver, providerInstanceId: instanceId, occurredAt: now };
    yield* sink.write({
      events: [
        {
          ...base,
          id: EventId.make("event:workflow-member-thread"),
          type: "thread.created",
          threadId: member,
          payload: makeSubagentChildThread({
            parentThread: parent,
            childThreadId: member,
            parentNodeId: memberTask.id,
            activeProviderThreadId: null,
            providerInstanceId: instanceId,
            modelSelection,
            title: "review:first",
            now,
            createdBy: "agent",
            creationSource: "provider",
          }),
        },
        {
          ...base,
          id: EventId.make("event:workflow-member-task"),
          type: "subagent.updated",
          threadId: coordinator.childThreadId,
          nodeId: memberTask.id,
          payload: memberTask,
        },
        {
          ...base,
          id: EventId.make("event:workflow-coordinator-task"),
          type: "subagent.updated",
          threadId: owner,
          runId: row.runId!,
          nodeId: row.id,
          payload: {
            ...row,
            workflow: {
              phases: [],
              agents: [
                { index: 1, label: "review:first", state: "running", childThreadId: member },
              ],
            },
          },
        },
      ],
    });
    return { coordinator: coordinator.childThreadId, member };
  });

it.effect("draws a provider workflow's steps from the thread that ran it and from a step", () =>
  Effect.gen(function* () {
    yield* createThread({ id: A, title: "Coordinator", message: { text: "Go" } });
    const workflow = yield* runClaudeWorkflow(A);
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(A);
    assert.deepEqual(
      links(graph),
      [
        `spawn ${A} ${workflow.coordinator}`,
        `spawn ${workflow.coordinator} ${workflow.member}`,
      ].toSorted(),
    );
    assert.deepInclude(nodeOf(graph, workflow.member), { origin: "workflow", status: "running" });
    const fromStep = yield* graphs.build(workflow.member);
    assert.deepEqual([fromStep.rootThreadId, fromStep.nodes], [A, graph.nodes]);
    assert.deepEqual(fromStep.edges, graph.edges);
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-provider-workflow"))),
);

const startRun = (input: {
  readonly runId: string;
  readonly startedByThreadId?: ThreadId;
  readonly parentRunId?: string;
}) =>
  Effect.gen(function* () {
    const store = yield* WorkflowStore.WorkflowStore;
    yield* store.runStarted({
      runId: input.runId,
      workflow: "release",
      version: 1,
      engineTag: "release@1",
      idempotencyKey: input.runId,
      input: {},
      ...(input.parentRunId === undefined
        ? {}
        : { parent: { runId: input.parentRunId, wait: "child" } }),
      ...(input.startedByThreadId === undefined
        ? {}
        : { startedByThreadId: input.startedByThreadId }),
    });
  });

const step = (id: string, runId: string, environmentId?: EnvironmentId) =>
  createThread({
    id: ThreadId.make(id),
    title: id,
    workflowRun: { runId, ...(environmentId === undefined ? {} : { environmentId }) },
    message: { text: `/eo-test ${id}` },
  }).pipe(Effect.as(ThreadId.make(id)));

it.effect("hangs a workflow's step threads under the thread that started the run", () =>
  Effect.gen(function* () {
    yield* createThread({ id: A, title: "Coordinator", message: { text: "Go" } });
    yield* startRun({ runId: "run-mine", startedByThreadId: A });
    // A run that run invoked belongs to the same starter.
    yield* startRun({ runId: "run-child", parentRunId: "run-mine" });
    // A trigger started this one. A later start under its key from A changes nothing.
    yield* startRun({ runId: "run-triggered" });
    yield* startRun({ runId: "run-triggered", startedByThreadId: A });
    const own = yield* step("thread:step:own", "run-mine");
    const nested = yield* step("thread:step:nested", "run-child");
    const triggered = yield* step("thread:step:triggered", "run-triggered");
    // Another environment's run with the same id is not this one.
    const foreign = yield* step("thread:step:foreign", "run-mine", elsewhere);

    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(A);
    assert.deepEqual(links(graph), [`spawn ${A} ${nested}`, `spawn ${A} ${own}`]);
    assert.deepInclude(nodeOf(graph, own), { origin: "workflow" });
    for (const from of [own, nested]) {
      const other = yield* graphs.build(from);
      assert.deepEqual(
        [other.rootThreadId, other.nodes, other.edges],
        [A, graph.nodes, graph.edges],
      );
    }
    for (const alone of [triggered, foreign]) {
      assert.deepEqual(
        (yield* graphs.build(alone)).nodes.map((node) => node.threadId),
        [alone],
      );
    }

    // A step that starts while the graph is open appears in it.
    const items = yield* Queue.unbounded<ThreadRelationGraphStreamItem>();
    const fiber = yield* graphs.subscribe(A).pipe(
      Stream.runForEach((item) => Queue.offer(items, item)),
      Effect.forkScoped,
    );
    yield* Queue.take(items);
    const late = yield* step("thread:step:late", "run-child");
    const grown = yield* Queue.take(items);
    assert.equal(grown.kind, "delta");
    if (grown.kind !== "delta") return;
    assert.deepEqual(
      grown.nodes.map((node) => node.threadId),
      [late],
    );
    yield* Fiber.interrupt(fiber);

    // A step's thread idles once its agent is done, so the step says how it went.
    const store = yield* WorkflowStore.WorkflowStore;
    const outcomes = [
      ["review", "completed", "completed", null],
      ["test", "failed", "failed", null],
      ["fix", "failed", "stopped", "cancelled"],
    ] as const;
    for (const [name, status, , detail] of outcomes) {
      const thread = ThreadId.make(`thread:step:${name}`);
      yield* createThread({ id: thread, title: name, workflowRun: { runId: "run-mine" } });
      yield* store.stepStarted("run-mine", name, "agent");
      yield* store.stepThread("run-mine", name, thread, null, `turn:${name}`);
      yield* store.stepEnded("run-mine", name, status, detail);
    }
    const ended = yield* graphs.build(A);
    for (const [name, , shown] of outcomes) {
      assert.deepInclude(nodeOf(ended, ThreadId.make(`thread:step:${name}`)), { status: shown });
    }
  }).pipe(Effect.scoped, Effect.provide(makeLayer("thread-relation-graph-workflow-steps"))),
);

const remove = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make(`delete:${threadId}`),
      threadId,
    });
  });

const ids = (graph: ThreadRelationGraphResult) => graph.nodes.map((node) => node.threadId);

it.effect("keeps a deleted thread's place while threads hang under it, and drops it after", () =>
  Effect.gen(function* () {
    const tasks = yield* seedDemoTree;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const items = yield* Queue.unbounded<ThreadRelationGraphStreamItem>();
    const fiber = yield* graphs.subscribe(A).pipe(
      Stream.runForEach((item) => Queue.offer(items, item)),
      Effect.forkScoped,
    );
    yield* Queue.take(items);
    yield* remove(B);
    const afterDelete = yield* Queue.take(items);
    assert.equal(afterDelete.kind, "delta");

    // Deleting B takes its subagents with it, so nothing hangs under B and its place goes too.
    const graph = yield* graphs.build(A);
    assert.deepEqual(ids(graph).toSorted(), [A, C].toSorted());
    // Nothing is counted to or from a thread that is gone.
    assert.deepEqual(messageCounts(graph), [`${A} ${C} 1`, `${C} ${A} 2`]);
    assert.equal((yield* graphs.build(B).pipe(Effect.flip)).reason, "not_found");
    assert.equal(
      (yield* graphs.build(tasks.review.childThreadId).pipe(Effect.flip)).reason,
      "not_found",
    );

    // A deleted root keeps its place while a thread it launched still hangs under it.
    yield* remove(A);
    const rootless = yield* graphs.build(C);
    assert.equal(rootless.rootThreadId, A);
    assert.deepInclude(nodeOf(rootless, A), { deleted: true, title: null, promptHead: null });
    assert.isTrue(links(rootless).includes(`launch ${A} ${C}`));
    // With nothing left under it, the place goes too.
    yield* remove(C);
    assert.equal((yield* graphs.build(C).pipe(Effect.flip)).reason, "not_found");
    yield* Fiber.interrupt(fiber);
  }).pipe(Effect.scoped, Effect.provide(makeLayer("thread-relation-graph-deleted"))),
);

it.effect("tells a side chat from a fork", () =>
  Effect.gen(function* () {
    yield* createThread({ id: A, title: "Mine", message: { text: "Go" } });
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const source = (yield* orchestrator.getThreadProjection(A)).thread;
    const now = yield* DateTime.now;
    const forks = [
      [ThreadId.make("thread:graph:aside"), true],
      [ThreadId.make("thread:graph:branch"), false],
    ] as const;
    yield* sink.write({
      events: forks.map(([id, sideChat]) => ({
        id: EventId.make(`event:fork:${id}`),
        type: "thread.created" as const,
        threadId: id,
        driver,
        providerInstanceId: instanceId,
        occurredAt: now,
        payload: {
          ...source,
          id,
          title: id,
          lineage: {
            parentThreadId: A,
            relationshipToParent: "fork" as const,
            rootThreadId: A,
            ...(sideChat ? { sideChat: true } : {}),
          },
        },
      })),
    });
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(A);
    assert.deepEqual(
      forks.map(([id]) => nodeOf(graph, id).origin),
      ["side-chat", "fork"],
    );
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-side-chat"))),
);

it.effect("says when a tree is larger than a graph holds", () =>
  Effect.gen(function* () {
    yield* createThread({ id: A, title: "Coordinator", message: { text: "Go" } });
    for (const id of [B, C, ThreadId.make("thread:graph:D")]) {
      yield* createThread({ id, title: id, by: "agent", launchedBy: { threadId: A } });
    }
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const graph = yield* graphs.build(A);
    // The earliest launches are kept.
    assert.deepEqual([graph.truncated, ids(graph)], [true, [A, B, C]]);
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-truncated", { maxNodes: 3 }))),
);

it.effect("finds the same root from any thread, in a loop of records and between equal times", () =>
  Effect.gen(function* () {
    // Records that name each other: not something a launch writes, but it must not diverge.
    yield* createThread({ id: B, title: "B", by: "agent", launchedBy: { threadId: C } });
    yield* createThread({ id: C, title: "C", by: "agent", launchedBy: { threadId: B } });
    // Two older launches made at the same moment, each first written to by the other.
    const left = ThreadId.make("thread:graph:tie-a");
    const right = ThreadId.make("thread:graph:tie-b");
    yield* createThread({
      id: right,
      title: "right",
      by: "agent",
      message: { text: "hi", sender: left },
      sameInstant: true,
    });
    yield* createThread({
      id: left,
      title: "left",
      by: "agent",
      message: { text: "hi", sender: right },
    });
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    for (const start of [B, C]) {
      const graph = yield* graphs.build(start);
      assert.deepEqual([graph.rootThreadId, ids(graph)], [B, [B, C]]);
      assert.deepEqual(links(graph), [`launch ${B} ${C}`]);
    }
    for (const start of [left, right]) {
      const graph = yield* graphs.build(start);
      assert.equal(graph.rootThreadId, left);
      assert.deepEqual(links(graph), [`launch? ${left} ${right}`]);
    }
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-loops"))),
);

it.effect("takes no link's word that its thread is one of this machine's", () =>
  Effect.gen(function* () {
    const claimed = ThreadId.make("thread:graph:claimed");
    yield* createThread({ id: A, title: "Mine", message: { text: "Go" } });
    yield* createThread({
      id: claimed,
      title: "Says A launched it",
      by: "agent",
      launchedBy: { threadId: A, environmentId: here },
      linkOrigin: { sessionId: "session:link", label: "Laptop", access: "full-access" },
    });
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    for (const [key, environmentId] of [
      ["says-here", here],
      ["elsewhere-with-a-local-id", elsewhere],
    ] as const) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${key}`),
        threadId: claimed,
        messageId: MessageId.make(`message:${key}`),
        linkedSender: { environmentId, threadId: A, title: "Mine" },
        text: key,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* TestClock.adjust("1 millis");
    }
    // A real message from A, so the two do share a tree to show in.
    const child = ThreadId.make("thread:graph:child");
    yield* createThread({ id: child, title: "Child", by: "agent", launchedBy: { threadId: A } });
    yield* send({ key: "real", from: A, to: child, text: "real" });

    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    assert.deepEqual(ids(yield* graphs.build(claimed)), [claimed]);
    assert.deepEqual(ids(yield* graphs.build(A)), [A, child]);
    assert.deepEqual((yield* graphs.messages({ a: A, b: claimed })).messages, []);
    assert.deepEqual(
      (yield* graphs.messages({ a: A, b: child })).messages.map((m) => [m.preview, m.opening]),
      // Launched with no message, so its first one only followed the launch.
      [["real", undefined]],
    );
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-claims"))),
);

it.effect("shows a task on another machine as a leaf, and a skill named late in a prompt", () =>
  Effect.gen(function* () {
    yield* createThread({ id: A, title: "Coordinator", message: { text: "Go" } });
    const lead = "Read the plan first. ".repeat(20);
    const task = yield* delegate(A, "far", `${lead}\nThen run /eo-review on it.`);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const row = (yield* orchestrator.getThreadProjection(A)).subagents.find(
      (candidate) => candidate.id === task.taskId,
    )!;
    const remote = ThreadId.make("thread:remote:worker");
    const now = yield* DateTime.now;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const local = nodeOf(yield* graphs.build(A), task.childThreadId);
    assert.equal(local.promptSkill, "eo-review");
    assert.isAtMost(local.promptHead!.length, THREAD_RELATION_PROMPT_HEAD_MAX_CHARS);
    assert.notInclude(local.promptHead!, "eo-review");
    // Nothing is sent when the start of the prompt already says it.
    assert.isUndefined(nodeOf(yield* graphs.build(A), A).promptSkill);

    const { childThreadId: _local, ...remoteRow } = row;
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:remote-task"),
          type: "subagent.updated",
          threadId: A,
          runId: row.runId!,
          nodeId: row.id,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            ...remoteRow,
            childThreadId: null,
            remoteChild: {
              environmentId: elsewhere,
              threadId: remote,
              label: "Studio Mac",
              title: "Far worker",
            },
          },
        },
      ],
    });
    const graph = yield* graphs.build(A);
    assert.deepInclude(nodeOf(graph, remote), {
      environmentId: elsewhere,
      environmentLabel: "Studio Mac",
      title: "Far worker",
      origin: "remote",
      promptSkill: "eo-review",
    });
    assert.isTrue(links(graph).includes(`spawn ${A} ${remote}`));
  }).pipe(Effect.provide(makeLayer("thread-relation-graph-leaf"))),
);

let treeReads = 0;

it.effect("reads a tree once per change, however many threads in it are watched", () =>
  Effect.gen(function* () {
    const tasks = yield* seedDemoTree;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const watch = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const items = yield* Queue.unbounded<ThreadRelationGraphStreamItem>();
        const ended = yield* graphs.subscribe(threadId).pipe(
          Stream.runForEach((item) => Queue.offer(items, item)),
          Effect.flip,
          Effect.forkScoped,
        );
        return { items, ended };
      });

    treeReads = 0;
    const fromRoot = yield* watch(A);
    const first = yield* Queue.take(fromRoot.items);
    const fromTask = yield* watch(tasks.review.childThreadId);
    assert.deepEqual(yield* Queue.take(fromTask.items), first);
    assert.equal(treeReads, 1);

    // A rename is one commit with nothing following from it.
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("rename:C"),
      threadId: C,
      title: "Batch two, renamed",
    });
    const changed = yield* Queue.take(fromRoot.items);
    assert.equal(changed.kind, "delta");
    assert.deepEqual(yield* Queue.take(fromTask.items), changed);
    assert.equal(treeReads, 2);

    // A watcher whose own thread is deleted is told so; the others keep following the tree.
    yield* remove(tasks.review.childThreadId);
    assert.equal((yield* Fiber.join(fromTask.ended)).reason, "not_found");
    const removed = yield* Queue.take(fromRoot.items);
    assert.equal(removed.kind, "delta");
    if (removed.kind !== "delta") return;
    assert.deepEqual(removed.removedThreadIds, [tasks.review.childThreadId]);

    // Once nobody watches, the next watcher reads the tree afresh.
    yield* Fiber.interrupt(fromRoot.ended);
    const readsSoFar = treeReads;
    const again = yield* watch(C);
    assert.equal((yield* Queue.take(again.items)).kind, "snapshot");
    assert.equal(treeReads, readsSoFar + 1);
    yield* Fiber.interrupt(again.ended);
  }).pipe(
    Effect.scoped,
    Effect.provide(makeLayer("thread-relation-graph-shared", { onRead: () => (treeReads += 1) })),
  ),
);

it.effect("waits for a shared tree to catch up with a thread that has only just joined it", () =>
  Effect.gen(function* () {
    yield* seedDemoTree;
    const graphs = yield* ThreadRelationGraph.ThreadRelationGraph;
    const watch = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const items = yield* Queue.unbounded<ThreadRelationGraphStreamItem>();
        const ended = yield* graphs.subscribe(threadId).pipe(
          Stream.runForEach((item) => Queue.offer(items, item)),
          Effect.forkScoped,
        );
        return Effect.raceFirst(
          Queue.take(items),
          Fiber.join(ended).pipe(Effect.andThen(Effect.never)),
        );
      });
    const fromRoot = yield* watch(A);
    yield* fromRoot;

    // The shared tree is not read again until the clock moves.
    const late = ThreadId.make("thread:graph:late");
    yield* createThread({
      id: late,
      title: "Just launched",
      by: "agent",
      launchedBy: { threadId: B },
    });
    const fromLate = yield* (yield* watch(late)).pipe(Effect.forkScoped);
    // A watcher who joined after it has the cached tree, so the late one has seen that tree too.
    yield* yield* watch(A);
    yield* TestClock.adjust("1 hour");

    const first = yield* Fiber.join(fromLate);
    assert.equal(first.kind, "snapshot");
    if (first.kind !== "snapshot") return;
    assert.include(ids(first.graph), late);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      makeLayer("thread-relation-graph-late-join", { rebuildDelay: Duration.hours(1) }),
    ),
  ),
);
